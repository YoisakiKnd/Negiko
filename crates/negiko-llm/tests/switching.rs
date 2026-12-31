mod support;
use negiko_llm::{LlmRequest, ToolDefinition};
use negiko_protocol::{AnthropicAuthStyle::*, UnifiedEvent::*, WireProtocol::*, *};
use serde_json::json;
use support::*;

fn request<'a>(thread: &'a CanonicalThread, model: &'a str) -> LlmRequest<'a> {
    let mut req = LlmRequest::new(model, thread);
    req.tools.push(ToolDefinition {
        name: "find".into(),
        description: "Find a path".into(),
        parameters: json!({"type":"object","properties":{"x":{"type":"integer"}}}),
    });
    req.max_output_tokens = Some(2048);
    req
}

fn thinking(chunk: &str, sig: Option<&str>) -> UnifiedEvent {
    ThinkingDelta {
        text: chunk.into(),
        signature_delta: sig.map(str::to_owned),
    }
}
fn call(id: &str) -> UnifiedEvent {
    ToolCallStarted {
        call_id: id.into(),
        name: "find".into(),
        title: None,
    }
}
fn args(id: &str, chunk: &str) -> UnifiedEvent {
    ToolCallArgsDelta {
        call_id: id.into(),
        args_chunk: chunk.into(),
    }
}
fn text(s: &str) -> UnifiedEvent {
    TextDelta { text: s.into() }
}

#[tokio::test]
async fn one_thread_switches_chat_messages_signed_replay_responses() {
    let mut thread = thread();
    let schema = json!({"type":"object","properties":{"x":{"type":"integer"}}});
    let ephemeral = json!({"type":"ephemeral"});
    let chat = sse(&[
        json!({"choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"A"}}]}),
        json!({"choices":[{"index":0,"delta":{"reasoning":"B"}}]}),
        json!({"choices":[{"index":0,"delta":{"content":"你好"},"finish_reason":"stop"}]}),
        json!({"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":4,"completion_tokens_details":{"reasoning_tokens":2}}}),
    ]) + "data: [DONE]\r\n\r\n";
    let (wire, events) = exchange(
        OpenAiCompletions,
        XApiKey,
        &request(&thread, "chat"),
        "200 OK",
        &chat,
        2,
    )
    .await;
    assert_eq!(
        wire.body,
        json!({"model":"chat","stream":true,"stream_options":{"include_usage":true},"max_completion_tokens":2048,
        "tools":[{"type":"function","function":{"name":"find","description":"Find a path","parameters":schema}}],
        "messages":[{"role":"system","content":"Be concise"},{"role":"user","content":"Hello"}]})
    );
    let events = events.unwrap();
    assert_eq!(
        events[1..],
        [
            thinking("A", None),
            thinking("B", None),
            text("你好"),
            TurnCompleted {
                response_id: None,
                usage: Some(TokenUsage {
                    input_tokens: 7,
                    output_tokens: 4,
                    reasoning_tokens: 2,
                    ..Default::default()
                }),
                stop_reason: "stop".into()
            }
        ]
    );
    thread.messages.push(aggregate(&events, "chat"));
    thread.messages.push(message(Role::User, "Find"));
    thread.messages.push(message(Role::User, "it"));

    let anthropic = sse(&[
        json!({"type":"message_start","message":{"usage":{"input_tokens":12,"output_tokens":1,"cache_creation_input_tokens":8,"cache_read_input_tokens":2}}}),
        json!({"type":"ping"}),
        json!({"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}),
        json!({"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"reason"}}),
        json!({"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"signed"}}),
        json!({"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"-proof"}}),
        json!({"type":"content_block_stop","index":0}),
        json!({"type":"content_block_start","index":1,"content_block":{"type":"text","text":"I"}}),
        json!({"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":" will"}}),
        json!({"type":"content_block_stop","index":1}),
        json!({"type":"content_block_start","index":2,"content_block":{"type":"tool_use","input":{},"id":"t1","name":"find"}}),
        json!({"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\"x\":"}}),
        json!({"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"1}"}}),
        json!({"type":"content_block_stop","index":2}),
        json!({"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":22}}),
        json!({"type":"message_stop"}),
    ]);
    let mut req = request(&thread, "claude");
    req.thinking = Some(json!({"type":"enabled","budget_tokens":1024}));
    let (wire, events) = exchange(AnthropicMessages, XApiKey, &req, "200 OK", &anthropic, 2).await;
    assert_eq!(
        wire.body,
        json!({"model":"claude","max_tokens":2048,"stream":true,"thinking":{"type":"enabled","budget_tokens":1024},
        "tools":[{"name":"find","description":"Find a path","input_schema":schema,"cache_control":ephemeral}],
        "system":[{"type":"text","text":"Be concise","cache_control":ephemeral}],
        "messages":[
            {"role":"user","content":[{"type":"text","text":"Hello"}]},
            {"role":"assistant","content":[{"type":"text","text":"你好","cache_control":ephemeral}]},
            {"role":"user","content":[{"type":"text","text":"Find"},{"type":"text","text":"it","cache_control":ephemeral}]}
        ]})
    );
    let events = events.unwrap();
    assert_eq!(
        events[1..],
        [
            thinking("reason", None),
            thinking("", Some("signed")),
            thinking("", Some("-proof")),
            text("I"),
            text(" will"),
            call("t1"),
            args("t1", "{\"x\":"),
            args("t1", "1}"),
            TurnCompleted {
                response_id: None,
                usage: Some(TokenUsage {
                    input_tokens: 12,
                    output_tokens: 22,
                    cache_creation_input_tokens: 8,
                    cache_read_input_tokens: 2,
                    ..Default::default()
                }),
                stop_reason: "tool_use".into()
            }
        ]
    );
    thread.messages.push(aggregate(&events, "claude"));
    thread.messages.push(CanonicalMessage {
        blocks: vec![ContentBlock::ToolResult {
            call_id: "t1".into(),
            content: "src".into(),
            is_error: false,
        }],
        ..message(Role::Tool, "")
    });
    thread.messages.push(message(Role::User, "continue"));
    let replay = sse(&[
        json!({"type":"message_start","message":{}}),
        json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":"Found"}}),
        json!({"type":"content_block_stop","index":0}),
        json!({"type":"message_delta","delta":{"stop_reason":"end_turn"}}),
        json!({"type":"message_stop"}),
    ]);
    let mut req = request(&thread, "claude");
    req.thinking = Some(json!({"type":"enabled","budget_tokens":1024}));
    let (wire, events) = exchange(AnthropicMessages, Bearer, &req, "200 OK", &replay, 3).await;
    let messages = wire.body["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 5);
    assert!(
        messages
            .windows(2)
            .all(|pair| pair[0]["role"] != pair[1]["role"])
    );
    assert_eq!(
        messages[3],
        json!({"role":"assistant","content":[
        {"type":"thinking","thinking":"reason","signature":"signed-proof"},
        {"type":"text","text":"I will"},
        {"type":"tool_use","name":"find","id":"t1","input":{"x":1},"cache_control":ephemeral}]})
    );
    assert_eq!(
        messages[4],
        json!({"role":"user","content":[
        {"type":"tool_result","tool_use_id":"t1","content":"src","is_error":false},
        {"type":"text","text":"continue","cache_control":ephemeral}]})
    );
    let events = events.unwrap();
    assert_eq!(
        events[1..],
        [
            text("Found"),
            TurnCompleted {
                response_id: None,
                usage: None,
                stop_reason: "end_turn".into()
            }
        ]
    );
    thread.messages.push(aggregate(&events, "claude"));
    thread.messages.push(message(Role::User, "Again"));

    let done = json!({"type":"function_call","id":"fc_1","call_id":"c2","name":"find","arguments":"{\"x\":2}"});
    let responses = sse(&[
        json!({"type":"response.created","response":{"id":"resp"}}),
        json!({"type":"response.reasoning_summary_text.delta","delta":"summary"}),
        json!({"type":"response.reasoning_text.delta","delta":"more"}),
        json!({"type":"response.output_text.delta","delta":"OK"}),
        json!({"type":"response.output_item.added","output_index":2,"item":{"type":"function_call","id":"fc_1","call_id":"c2","name":"find","arguments":""}}),
        json!({"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"{\"x\":"}),
        json!({"type":"response.function_call_arguments.delta","output_index":2,"delta":"2}"}),
        json!({"type":"response.output_item.done","output_index":2,"item":done}),
        json!({"type":"response.completed","response":{"output":[done],"usage":{"input_tokens":20,"output_tokens":5,"input_tokens_details":{"cached_tokens":8}}}}),
    ]);
    let mut req = request(&thread, "reasoner");
    req.reasoning = Some(json!({"effort":"medium"}));
    let (wire, events) = exchange(OpenAiResponses, XApiKey, &req, "200 OK", &responses, 2).await;
    assert_eq!(
        wire.body,
        json!({"model":"reasoner","max_output_tokens":2048,"stream":true,"reasoning":{"effort":"medium"},"instructions":"Be concise",
        "tools":[{"type":"function","name":"find","description":"Find a path","parameters":schema}],
        "input":[
            {"type":"message","role":"user","content":[{"type":"input_text","text":"Hello"}]},
            {"type":"message","role":"assistant","content":"你好"},
            {"type":"message","role":"user","content":[{"type":"input_text","text":"Find"}]},
            {"type":"message","role":"user","content":[{"type":"input_text","text":"it"}]},
            {"type":"message","role":"assistant","content":"I will"},
            {"type":"function_call","call_id":"t1","name":"find","arguments":"{\"x\":1}"},
            {"type":"function_call_output","call_id":"t1","output":"src"},
            {"type":"message","role":"user","content":[{"type":"input_text","text":"continue"}]},
            {"type":"message","role":"assistant","content":"Found"},
            {"type":"message","role":"user","content":[{"type":"input_text","text":"Again"}]}
        ]})
    );
    let events = events.unwrap();
    assert_eq!(
        events[1..],
        [
            thinking("summary", None),
            thinking("more", None),
            text("OK"),
            call("c2"),
            args("c2", "{\"x\":"),
            args("c2", "2}"),
            TurnCompleted {
                response_id: Some("resp".into()),
                usage: Some(TokenUsage {
                    input_tokens: 20,
                    output_tokens: 5,
                    cache_read_input_tokens: 8,
                    ..Default::default()
                }),
                stop_reason: "completed".into()
            }
        ]
    );
    let final_msg = aggregate(&events, "reasoner");
    assert_eq!(
        final_msg.blocks[2],
        ContentBlock::ToolUse {
            call_id: "c2".into(),
            name: "find".into(),
            input_json: "{\"x\":2}".into()
        }
    );
    thread.messages.push(final_msg);
}
