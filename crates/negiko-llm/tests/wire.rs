mod support;
use negiko_llm::{LlmClient, LlmError, LlmRequest};
use negiko_protocol::{AnthropicAuthStyle::*, UnifiedEvent::*, WireProtocol::*, *};
use serde_json::{Value, json};
use support::*;

#[tokio::test]
async fn stable_tools_and_four_anthropic_breakpoints() {
    let mut t = thread();
    for _ in 0..5 {
        t.messages.push(message(Role::Assistant, "answer"));
        t.messages.push(message(Role::User, "more"));
    }
    let mut req = LlmRequest::new("m", &t);
    req.tools = ["z", "a"]
        .map(|name| negiko_llm::ToolDefinition {
            name: name.into(),
            description: "test".into(),
            parameters: json!({"type":"object","properties":{"z":{},"a":{}}}),
        })
        .into();
    for protocol in [AnthropicMessages, OpenAiResponses, OpenAiCompletions] {
        let (first, _) = exchange(protocol, Bearer, &req, "400 Bad Request", "", 1).await;
        req.tools.reverse();
        let (second, _) = exchange(protocol, Bearer, &req, "400 Bad Request", "", 1).await;
        assert_eq!(first.body["tools"], second.body["tools"]);
        if protocol == AnthropicMessages {
            let body = first.body;
            assert_eq!(body.to_string().matches("cache_control").count(), 4);
            for pointer in [
                "/tools/1",
                "/system/0",
                "/messages/9/content/0",
                "/messages/10/content/0",
            ] {
                assert_eq!(
                    body.pointer(pointer).unwrap()["cache_control"],
                    json!({"type":"ephemeral"})
                );
            }
        }
    }
}

#[tokio::test]
async fn retry_after_precedes_one_response_stream() {
    use futures_util::TryStreamExt;
    use tokio::{
        io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
        time::{Duration, Instant, timeout},
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let p:ProviderProfile=serde_json::from_value(json!({"id":"live","name":"live","scope":"local","protocol":"openai_responses","base_url":format!("http://{}/v1",listener.local_addr().unwrap())})).unwrap();
    let server = async {
        let mut original = Vec::new();
        let start = Instant::now();
        for attempt in 0..2 {
            let mut io = BufReader::new(listener.accept().await.unwrap().0);
            let mut len = 0;
            loop {
                let mut line = String::new();
                assert!(io.read_line(&mut line).await.unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; len];
            io.read_exact(&mut body).await.unwrap();
            if attempt == 0 {
                original = body;
                io.get_mut().write_all(b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
            } else {
                assert!(start.elapsed() >= Duration::from_secs(1));
                assert_eq!(body, original);
                let stream = sse(&[
                    json!({"type":"response.created"}),
                    json!({"type":"response.output_text.delta","delta":"once"}),
                    json!({"type":"response.completed","response":{"id":"resp_42"}}),
                ]);
                io.get_mut().write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{stream}").as_bytes()).await.unwrap();
            }
        }
    };
    let receive = async {
        let t = thread();
        let events = LlmClient::new()
            .unwrap()
            .stream_turn(&p, "key", &LlmRequest::new("m", &t))
            .await
            .unwrap()
            .try_collect::<Vec<_>>()
            .await
            .unwrap();
        assert!(
            matches!(events.as_slice(),[TurnStarted{..},TextDelta{text},TurnCompleted{response_id:Some(meta),..}] if text=="once" && meta.response_id.as_deref()==Some("resp_42") && meta.ttft_ms.unwrap() >= 1000 && meta.duration_ms >= meta.ttft_ms)
        );
    };
    timeout(Duration::from_secs(4), async {
        tokio::join!(server, receive)
    })
    .await
    .unwrap();
}

fn delta(value: Value) -> Value {
    json!({"choices":[{"index":0,"delta":value}]})
}
fn chat(frames: &[Value]) -> String {
    sse(frames) + "data: [DONE]\n\n"
}

#[tokio::test]
async fn leading_tags_in_two_byte_deltas_and_split_utf8_transport() {
    let t = thread();
    let mut req = LlmRequest::new("m", &t);
    req.parse_think_tags = true;
    let chunks = [
        "<t",
        "hi",
        "nk",
        ">a",
        "猫🧅",
        "</",
        "th",
        "in",
        "k>",
        "答",
        "<think>literal</think>",
    ];
    let data = chat(&chunks.map(|chunk| delta(json!({"content":chunk}))));
    let (_, events) = exchange(OpenAiCompletions, Bearer, &req, "200 OK", &data, 2).await;
    let events = events.unwrap();
    assert_eq!(
        events[1..],
        [
            ThinkingDelta {
                text: "a".into(),
                signature_delta: None
            },
            ThinkingDelta {
                text: "猫🧅".into(),
                signature_delta: None
            },
            TextDelta { text: "答".into() },
            TextDelta {
                text: "<think>literal</think>".into()
            },
            TurnCompleted {
                response_id: None,
                usage: None,
                stop_reason: "stop".into()
            }
        ]
    );
    assert_eq!(
        aggregate(&events, "m").blocks,
        vec![
            ContentBlock::Thinking {
                text: "a猫🧅".into(),
                signature: None
            },
            ContentBlock::Text {
                text: "答<think>literal</think>".into()
            }
        ]
    );
}

#[tokio::test]
async fn tag_parser_is_opt_in_and_never_loses_partial_delimiters() {
    let t = thread();
    for (enabled, input, thought, visible) in [
        (false, "<think>real</think>", "", "<think>real</think>"),
        (true, "<th", "", "<th"),
        (true, "<thing>abc", "", "<thing>abc"),
        (true, "<think>猫</th", "猫</th", ""),
        (true, "<think>猫</thi!nk></think>🪐", "猫</thi!nk>", "🪐"),
        (
            true,
            "intro<think>inline</think>",
            "",
            "intro<think>inline</think>",
        ),
    ] {
        let mut req = LlmRequest::new("m", &t);
        req.parse_think_tags = enabled;
        let data = chat(&[delta(json!({"content":input}))]);
        let (_, events) = exchange(OpenAiCompletions, Bearer, &req, "200 OK", &data, 1).await;
        let msg = aggregate(&events.unwrap(), "m");
        let mut expected = Vec::new();
        if !thought.is_empty() {
            expected.push(ContentBlock::Thinking {
                text: thought.into(),
                signature: None,
            });
        }
        if !visible.is_empty() {
            expected.push(ContentBlock::Text {
                text: visible.into(),
            });
        }
        assert_eq!(msg.blocks, expected);
    }
}

#[tokio::test]
async fn chat_interleaved_tools_fragmented_identity_and_history() {
    let mut t = thread();
    t.messages.push(message(Role::User, "again"));
    let data = chat(&[
        delta(
            json!({"tool_calls":[{"index":0,"id":"call_","function":{"name":"ge","arguments":""}},{"index":1,"id":"b","function":{"name":"list"}}]}),
        ),
        delta(
            json!({"tool_calls":[{"index":0,"id":"a","function":{"name":"t","arguments":"{\"x\":"}},{"index":1,"function":{"arguments":"{"}}]}),
        ),
        delta(
            json!({"tool_calls":[{"index":1,"function":{"arguments":"}"}},{"index":0,"function":{"arguments":"0}"}}]}),
        ),
        json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}]}),
    ]);
    let (wire, events) = exchange(
        OpenAiCompletions,
        Bearer,
        &LlmRequest::new("m", &t),
        "200 OK",
        &data,
        3,
    )
    .await;
    assert_eq!(
        wire.body["messages"][1],
        json!({"role":"user","content":"Hello\nagain"})
    );
    let events = events.unwrap();
    assert_eq!(
        events[1..],
        [
            ToolCallStarted {
                call_id: "call_a".into(),
                name: "get".into(),
                title: None
            },
            ToolCallArgsDelta {
                call_id: "call_a".into(),
                args_chunk: "{\"x\":".into()
            },
            ToolCallStarted {
                call_id: "b".into(),
                name: "list".into(),
                title: None
            },
            ToolCallArgsDelta {
                call_id: "b".into(),
                args_chunk: "{".into()
            },
            ToolCallArgsDelta {
                call_id: "b".into(),
                args_chunk: "}".into()
            },
            ToolCallArgsDelta {
                call_id: "call_a".into(),
                args_chunk: "0}".into()
            },
            TurnCompleted {
                response_id: None,
                usage: None,
                stop_reason: "tool_calls".into()
            },
        ]
    );
    t.messages.push(aggregate(&events, "m"));
    t.messages.push(CanonicalMessage {
        blocks: ["call_a", "b"]
            .map(|id| ContentBlock::ToolResult {
                call_id: id.into(),
                content: "ok".into(),
                is_error: false,
            })
            .into(),
        ..message(Role::Tool, "")
    });
    let (wire, _) = exchange(
        OpenAiCompletions,
        Bearer,
        &LlmRequest::new("m", &t),
        "200 OK",
        &chat(&[]),
        2,
    )
    .await;
    assert_eq!(
        &wire.body["messages"].as_array().unwrap()[2..],
        &[
            json!({"role":"assistant","content":null,"tool_calls":[
                {"id":"call_a","type":"function","function":{"name":"get","arguments":"{\"x\":0}"}},
                {"id":"b","type":"function","function":{"name":"list","arguments":"{}"}}
            ]}),
            json!({"role":"tool","tool_call_id":"call_a","content":"ok"}),
            json!({"role":"tool","tool_call_id":"b","content":"ok"})
        ]
    );
}

#[tokio::test]
async fn responses_incremental_context_event_names_multiline_and_done_snapshot() {
    let mut t = thread();
    t.messages.push(message(Role::Assistant, "Earlier"));
    t.messages.push(message(Role::User, "Next"));
    let mut req = LlmRequest::new("m", &t);
    req.previous_response_id = Some("resp1");
    let data = String::from(
        "event: response.created\ndata: {}\n\nevent: response.output_text.delta\ndata: {\ndata: \"delta\":\"🪴\"}\n\n",
    ) + &sse(&[
        json!({"type":"response.output_item.added","item":{"id":"item","call_id":"call","type":"function_call","name":"fn"}}),
        json!({"type":"response.function_call_arguments.delta","item_id":"item","delta":"{"}),
        json!({"type":"response.function_call_arguments.done","item_id":"item","arguments":"{}"}),
        json!({"type":"response.output_item.done","item":{"id":"item","call_id":"call","type":"function_call","name":"fn","arguments":"{}"}}),
        json!({"type":"response.output_item.done","item":{"id":"other","call_id":"second","type":"function_call","name":"fn","arguments":"{}"}}),
        json!({"type":"response.completed","response":{"status":"completed"}}),
    ]);
    let (wire, events) = exchange(OpenAiResponses, Bearer, &req, "200 OK", &data, 1).await;
    assert_eq!(
        wire.body,
        json!({"model":"m","stream":true,"instructions":"Be concise","previous_response_id":"resp1","input":[{"role":"user","type":"message","content":[{"type":"input_text","text":"Next"}]}]})
    );
    let events = events.unwrap();
    assert_eq!(
        events[1],
        TextDelta {
            text: "🪴".into()
        }
    );
    assert_eq!(
        events[4],
        ToolCallArgsDelta {
            call_id: "call".into(),
            args_chunk: "}".into()
        }
    );
    let msg = aggregate(&events, "m");
    assert_eq!(
        msg.blocks[1..],
        ["call", "second"].map(|id| ContentBlock::ToolUse {
            call_id: id.into(),
            name: "fn".into(),
            input_json: "{}".into()
        })
    );
}

#[tokio::test]
async fn responses_preserves_assistant_boundaries_and_normalized_tool_snapshots() {
    let mut t = thread();
    let mut reply = message(Role::Assistant, "a");
    reply.blocks.push(ContentBlock::Text { text: "b".into() });
    t.messages.push(reply);
    t.messages.push(message(Role::User, "next"));
    let req = LlmRequest::new("m", &t);
    let streamed = r#"{"a": 1}"#;
    for (snapshot, equivalent) in [(r#"{"a":1}"#, true), (r#"{"a":2}"#, false)] {
        let done = json!({"id":"item","call_id":"call","type":"function_call","name":"fn","arguments":snapshot});
        let frames = sse(&[
            json!({"type":"response.created"}),
            json!({"type":"response.output_item.added","item":{"id":"item","call_id":"call","type":"function_call","name":"fn"}}),
            json!({"type":"response.function_call_arguments.delta","item_id":"item","delta":streamed}),
            json!({"type":"response.function_call_arguments.done","item_id":"item","arguments":snapshot}),
            json!({"type":"response.output_item.done","item":done}),
            json!({"type":"response.completed","response":{"status":"completed","output":[done]}}),
        ]);
        let (wire, result) = exchange(OpenAiResponses, Bearer, &req, "200 OK", &frames, 2).await;
        assert_eq!(wire.body["input"][1]["content"], "a\nb");
        if !equivalent {
            assert!(matches!(
                result,
                Err(LlmError::Protocol("inconsistent argument snapshot"))
            ));
            continue;
        }
        let events = result.unwrap();
        assert_eq!(events.len(), 4);
        assert_eq!(
            events[2],
            ToolCallArgsDelta {
                call_id: "call".into(),
                args_chunk: streamed.into()
            }
        );
        assert_eq!(
            aggregate(&events, "m").blocks,
            [ContentBlock::ToolUse {
                call_id: "call".into(),
                name: "fn".into(),
                input_json: streamed.into()
            }]
        );
    }
}

#[tokio::test]
async fn image_blocks_follow_each_provider_schema() {
    let mut t = thread();
    t.messages[1].blocks.push(ContentBlock::Image {
        mime_type: "image/png".into(),
        data_base64: "AA==".into(),
    });
    let req = LlmRequest::new("m", &t);
    for (protocol, pointer, expected) in [
        (
            OpenAiResponses,
            "/input/0/content/1",
            json!({"type":"input_image","image_url":"data:image/png;base64,AA=="}),
        ),
        (
            OpenAiCompletions,
            "/messages/1/content/1",
            json!({"type":"image_url","image_url":{"url":"data:image/png;base64,AA=="}}),
        ),
        (
            AnthropicMessages,
            "/messages/0/content/1",
            json!({"type":"image","source":{"type":"base64","media_type":"image/png","data":"AA=="},"cache_control":{"type":"ephemeral"}}),
        ),
    ] {
        let (wire, result) = exchange(protocol, Bearer, &req, "429 Too Many Requests", "", 3).await;
        assert!(matches!(result,Err(LlmError::Status {status,..}) if status.as_u16()==429));
        assert_eq!(wire.body.pointer(pointer), Some(&expected));
    }
}

#[tokio::test]
async fn upstream_http_errors_preserve_status_code_and_message() {
    let t = thread();
    let req = LlmRequest::new("m", &t);
    for (line, body, expected_code, expected_message) in [
        (
            "400 Bad Request",
            r#"{"error":{"code":"bad_budget","type":"invalid","message":"budget_tokens must be >= 1024"}}"#,
            Some("bad_budget"),
            "budget_tokens must be >= 1024",
        ),
        (
            "429 Too Many Requests",
            r#"{"error":{"type":"rate_limit_error","message":"slow down"}}"#,
            Some("rate_limit_error"),
            "slow down",
        ),
        (
            "503 Service Unavailable",
            "  maintenance 🛠\n",
            None,
            "maintenance 🛠",
        ),
    ] {
        let (_, result) = exchange(AnthropicMessages, XApiKey, &req, line, body, 2).await;
        let error = result.unwrap_err();
        assert!(error.to_string().contains(expected_message));
        let LlmError::Status {
            status,
            code,
            message,
        } = error
        else {
            panic!("missing status")
        };
        assert_eq!(status.as_str(), &line[..3]);
        assert_eq!(code.as_deref(), expected_code);
        assert_eq!(message, expected_message);
    }
}

#[tokio::test]
async fn upstream_error_snippets_are_byte_bounded_and_utf8_safe() {
    let t = thread();
    let req = LlmRequest::new("m", &t);
    for len in [16384, 16383] {
        let prefix = "x".repeat(len);
        let body = format!("{prefix}猫discarded");
        let (_, result) =
            exchange(OpenAiResponses, Bearer, &req, "502 Bad Gateway", &body, 997).await;
        let Err(LlmError::Status {
            status,
            code,
            message,
        }) = result
        else {
            panic!("missing status")
        };
        assert_eq!(status.as_u16(), 502);
        assert_eq!(code, None);
        assert_eq!(message, prefix);
    }
}

#[tokio::test]
async fn provider_errors_are_terminal_not_successes() {
    let t = thread();
    for (protocol, frame) in [
        (
            OpenAiResponses,
            json!({"type":"response.failed","response":{"error":{"code":"quota","message":"no"}}}),
        ),
        (
            OpenAiResponses,
            json!({"type":"error","code":"quota","message":"no"}),
        ),
        (
            OpenAiCompletions,
            json!({"error":{"code":"quota","message":"no"}}),
        ),
        (
            AnthropicMessages,
            json!({"type":"error","error":{"type":"quota","message":"no"}}),
        ),
    ] {
        let (_, events) = exchange(
            protocol,
            Bearer,
            &LlmRequest::new("m", &t),
            "200 OK",
            &chat(&[frame]),
            1,
        )
        .await;
        assert_eq!(
            events.unwrap()[1..],
            [Error {
                code: "quota".into(),
                message: "no".into()
            }]
        );
    }
}

#[tokio::test]
async fn invalid_json_truncated_stream_and_orphan_deltas_fail_closed() {
    let t = thread();
    let req = LlmRequest::new("m", &t);
    let (_, events) = exchange(
        OpenAiCompletions,
        Bearer,
        &req,
        "200 OK",
        "data: {bad}\n\n",
        2,
    )
    .await;
    assert!(matches!(events, Err(LlmError::Json(_))));
    for (protocol, frame) in [
        (OpenAiCompletions, delta(json!({"content":"partial"}))),
        (
            AnthropicMessages,
            json!({"type":"message_start","message":{}}),
        ),
        (OpenAiResponses, json!({"type":"response.created"})),
    ] {
        let (_, events) = exchange(protocol, Bearer, &req, "200 OK", &sse(&[frame]), 2).await;
        assert!(matches!(events, Err(LlmError::UnexpectedEof)));
    }
    let (_,events)=exchange(OpenAiResponses,Bearer,&req,"200 OK",&sse(&[json!({"type":"response.function_call_arguments.delta","item_id":"unknown","delta":"{"})]),3).await;
    assert!(matches!(events, Err(LlmError::Protocol(_))));
    let (_,events)=exchange(AnthropicMessages,Bearer,&req,"200 OK",&sse(&[json!({"type":"message_start"}),json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lost"}})]),3).await;
    assert!(matches!(events, Err(LlmError::Protocol(_))));
}

#[tokio::test]
async fn reserved_headers_and_bad_replay_json_rejected_before_network() {
    let mut t = thread();
    let mut p:ProviderProfile=serde_json::from_value(json!({"id":"host","name":"host","base_url":"not a URL","scope":"local","protocol":"anthropic_messages","extra_headers":{"AUTHORIZATION":"override"}})).unwrap();
    let client = LlmClient::new().unwrap();
    assert!(matches!(
        client.stream_turn(&p, "x", &LlmRequest::new("m", &t)).await,
        Err(LlmError::InvalidRequest(_))
    ));
    p.extra_headers.clear();
    t.messages.push(CanonicalMessage {
        blocks: vec![ContentBlock::ToolUse {
            call_id: "i".into(),
            name: "n".into(),
            input_json: "{".into(),
        }],
        ..message(Role::Assistant, "")
    });
    assert!(matches!(
        client.stream_turn(&p, "x", &LlmRequest::new("m", &t)).await,
        Err(LlmError::InvalidRequest(_))
    ));
}

#[tokio::test]
async fn first_tool_fragment_is_observable_before_the_server_sends_done() {
    use futures_util::TryStreamExt;
    use tokio::{
        io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
        time::{Duration, timeout},
    };

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let provider: ProviderProfile = serde_json::from_value(json!({
        "id":"live", "name":"live", "scope":"local", "protocol":"openai_responses",
        "base_url":format!("http://{}/v1",listener.local_addr().unwrap())
    }))
    .unwrap();
    let t = thread();
    let req = LlmRequest::new("m", &t);
    let client = LlmClient::new().unwrap();
    let server = async {
        let (socket, _) = listener.accept().await.unwrap();
        let mut reader = BufReader::new(socket);
        let mut len = None;
        loop {
            let mut line = String::new();
            assert!(reader.read_line(&mut line).await.unwrap() > 0);
            if line == "\r\n" {
                break;
            }
            if let Some(size) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                len = Some(size.trim().parse::<usize>().unwrap());
            }
        }
        reader.read_exact(&mut vec![0; len.unwrap()]).await.unwrap();
        let mut socket = reader.into_inner();
        socket
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        socket.write_all(sse(&[
            json!({"type":"response.created"}),
            json!({"type":"response.output_item.added","item":{"id":"i","type":"function_call","name":"live","call_id":"a"}}),
            json!({"type":"response.function_call_arguments.delta","item_id":"i","delta":"{"}),
        ]).as_bytes()).await.unwrap();
        socket
    };
    timeout(Duration::from_secs(5), async {
        let (mut socket, stream) = tokio::join!(server, client.stream_turn(&provider, "key", &req));
        let mut stream = stream.unwrap();
        assert!(matches!(
            stream.try_next().await.unwrap(),
            Some(TurnStarted { .. })
        ));
        assert!(matches!(
            stream.try_next().await.unwrap(),
            Some(ToolCallStarted { .. })
        ));
        assert_eq!(
            stream.try_next().await.unwrap(),
            Some(ToolCallArgsDelta {
                call_id: "a".into(),
                args_chunk: "{".into()
            })
        );
        socket.write_all(sse(&[
            json!({"type":"response.function_call_arguments.delta","item_id":"i","delta":"}"}),
            json!({"type":"response.completed","response":{"status":"completed"}}),
        ]).as_bytes()).await.unwrap();
        assert_eq!(
            stream.try_next().await.unwrap(),
            Some(ToolCallArgsDelta {
                call_id: "a".into(),
                args_chunk: "}".into()
            })
        );
        assert!(matches!(
            stream.try_next().await.unwrap(),
            Some(TurnCompleted { .. })
        ));
        assert!(stream.try_next().await.unwrap().is_none());
    })
    .await
    .expect("driver buffered until connection close");
}

#[tokio::test]
async fn transient_generation_options_reach_each_wire_protocol() {
    let t = thread();
    let original = t.clone();
    let mut req = LlmRequest::new("m", &t);
    req.system_prompt = Some("Only now".into());
    req.temperature = Some(0.7);
    req.reasoning_effort = Some("high".into());
    async fn body(protocol: WireProtocol, req: &LlmRequest<'_>) -> Value {
        exchange(protocol, Bearer, req, "200 OK", "data: [DONE]\n\n", 16)
            .await
            .0
            .body
    }
    let r = body(OpenAiResponses, &req).await;
    assert_eq!(r["instructions"], "Only now\nBe concise");
    assert_eq!(r["temperature"], 0.7);
    assert_eq!(r["reasoning"], json!({"effort":"high","summary":"auto"}));
    req.reasoning = Some(json!({"effort":"low"}));
    assert_eq!(
        body(OpenAiResponses, &req).await["reasoning"],
        json!({"effort":"low"})
    );
    let c = body(OpenAiCompletions, &req).await;
    assert_eq!(
        c["messages"][0],
        json!({"role":"system","content":"Only now"})
    );
    assert_eq!(c["messages"][1]["content"], "Be concise");
    assert_eq!(c["temperature"], 0.7);
    assert_eq!(c["reasoning_effort"], "high");
    for (effort, budget) in [("low", 2048), ("medium", 8192), ("high", 16384)] {
        req.reasoning_effort = Some(effort.into());
        let a = body(AnthropicMessages, &req).await;
        assert_eq!(a["system"][0]["text"], "Only now");
        assert!(a.get("temperature").is_none());
        assert_eq!(
            a["thinking"],
            json!({"type":"enabled","budget_tokens":budget})
        );
        assert!(a["max_tokens"].as_i64().unwrap() > budget);
    }
    req.thinking_budget_tokens = Some(3500);
    assert_eq!(
        body(AnthropicMessages, &req).await["thinking"]["budget_tokens"],
        3500
    );
    req.max_output_tokens = Some(3000);
    assert_eq!(
        body(AnthropicMessages, &req).await["thinking"]["budget_tokens"],
        2999
    );
    req.thinking_budget_tokens = None;
    req.reasoning_effort = None;
    assert_eq!(body(AnthropicMessages, &req).await["temperature"], 0.7);
    assert_eq!(original, t);
}

#[tokio::test]
async fn real_discovery_auth_headers_and_model_list_variants() {
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
    };
    let client = LlmClient::new().unwrap();
    for (protocol, style, body) in [
        (
            OpenAiResponses,
            Bearer,
            json!({"data":[{"id":"z"},{"id":"a"},{"id":"z"}]}),
        ),
        (OpenAiCompletions, Bearer, json!(["z",{"id":"a"}])),
        (
            AnthropicMessages,
            XApiKey,
            json!({"data":[{"id":"z"},{"id":"a","display_name":"Claude","max_input_tokens":200000}]}),
        ),
        (
            AnthropicMessages,
            Bearer,
            json!({"models":[{"id":"z"},{"id":"a","display_name":"Claude","max_input_tokens":200000}]}),
        ),
        (
            OpenAiCompletions,
            Bearer,
            json!({"data":[{"id":"z"},{"id":"a","name":"Router","context_length":32000,"architecture":{"input_modalities":["image"]},"supported_parameters":["tools","reasoning"]}]}),
        ),
    ] {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let profile=serde_json::from_value(json!({"id":"test","name":"Test","base_url":format!("http://{}/v1/",server.local_addr().unwrap()),"scope":"local","protocol":protocol,"auth_style":style,"extra_headers":{"x-project":"negiko"}})).unwrap();
        let serve = async {
            let mut reader = BufReader::new(server.accept().await.unwrap().0);
            let mut request = String::new();
            while !request.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut request).await.unwrap() > 0);
            }
            assert!(request.starts_with("GET /v1/models HTTP/1.1\r\n"));
            assert!(request.contains("x-project: negiko"));
            assert!(request.contains("accept: application/json"));
            assert!(request.contains(if style == XApiKey {
                "x-api-key: key"
            } else {
                "authorization: Bearer key"
            }));
            assert_eq!(
                request.contains("anthropic-version: 2023-06-01"),
                protocol == AnthropicMessages
            );
            reader.get_mut().write_all(format!("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\n\r\n{body}").as_bytes()).await.unwrap();
        };
        let (_, models) = tokio::join!(serve, client.discover_models(&profile, "key"));
        let models = models.unwrap();
        assert_eq!(
            models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["a", "z"]
        );
        let m = &models[0];
        if protocol == AnthropicMessages {
            assert_eq!(m.display_name.as_deref(), Some("Claude"));
            assert_eq!(m.context_window, Some(200000));
        }
        if body["data"][1]["name"] == "Router" {
            assert!(m.supports_vision && m.supports_reasoning && m.supports_tools);
            assert_eq!(m.context_window, Some(32000));
            assert_eq!(m.display_name.as_deref(), Some("Router"));
        }
    }
}
