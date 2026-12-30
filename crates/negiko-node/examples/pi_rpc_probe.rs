//! Deterministic mock `pi --mode rpc` subprocess for Stage 1 integration tests.
//! Exercises strict LF JSONL (including U+2028/U+2029 inside JSON strings),
//! stderr diagnostics, state/model/thinking/commands/stats queries, prompt with
//! images, live steer & follow_up during streaming, write/edit file diffs,
//! extension_ui_request confirm/select dialogs, compact, cancel, and --session resume.
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{self, BufRead, Write},
    path::PathBuf,
};

fn emit(v: &Value) {
    let mut out = io::stdout().lock();
    let line = serde_json::to_string(v).unwrap();
    out.write_all(line.as_bytes()).unwrap();
    out.write_all(b"\n").unwrap();
    out.flush().unwrap();
}

fn read_cmd(stdin: &mut io::BufReader<io::StdinLock<'_>>, buf: &mut Vec<u8>) -> Option<Value> {
    loop {
        buf.clear();
        let n = stdin.read_until(b'\n', buf).ok()?;
        if n == 0 {
            return None;
        }
        if buf.last() == Some(&b'\n') {
            buf.pop();
        }
        if buf.last() == Some(&b'\r') {
            buf.pop();
        }
        if buf.iter().all(|b| b.is_ascii_whitespace()) {
            continue;
        }
        return serde_json::from_slice(buf).ok();
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut resumed_session: Option<String> = None;
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--session" && i + 1 < args.len() {
            resumed_session = Some(args[i + 1].clone());
            i += 2;
        } else {
            i += 1;
        }
    }

    // Write non-JSON diagnostics to stderr: host must continuously drain and never parse stderr.
    eprintln!("pi-rpc-probe starting (not json {{broken");

    let cwd = env::current_dir().unwrap();
    let session_file = resumed_session.clone().unwrap_or_else(|| {
        cwd.join(".pi-session-1.jsonl")
            .to_string_lossy()
            .into_owned()
    });
    let session_id = "pi-sess-001".to_owned();

    let mut provider = "anthropic".to_owned();
    let mut model_id = "claude-sonnet-4".to_owned();
    let mut model_name = "Claude Sonnet 4".to_owned();
    let mut context_window: u64 = 200_000;
    let mut thinking_level = "medium".to_owned();
    let mut context_tokens: Option<u64> = Some(12_000);
    let mut context_percent: Option<f64> = Some(6.0);
    let mut cost: f64 = 0.05;
    let mut saw_get_messages = false;

    let stdin_handle = io::stdin();
    let mut reader = io::BufReader::new(stdin_handle.lock());
    let mut buf = Vec::new();

    while let Some(cmd) = read_cmd(&mut reader, &mut buf) {
        let id = cmd.get("id").cloned();
        let respond = |command: &str, success: bool, data: Option<Value>, error: Option<&str>| {
            let mut resp = json!({
                "type": "response",
                "command": command,
                "success": success,
            });
            if let Some(id) = &id {
                resp["id"] = id.clone();
            }
            if let Some(d) = data {
                resp["data"] = d;
            }
            if let Some(e) = error {
                resp["error"] = Value::String(e.to_owned());
            }
            emit(&resp);
        };

        match cmd["type"].as_str().unwrap_or("") {
            "get_state" => {
                respond(
                    "get_state",
                    true,
                    Some(json!({
                        "model": {
                            "id": model_id,
                            "name": model_name,
                            "provider": provider,
                            "contextWindow": context_window,
                            "reasoning": true,
                        },
                        "thinkingLevel": thinking_level,
                        "isStreaming": false,
                        "isCompacting": false,
                        "sessionFile": session_file,
                        "sessionId": session_id,
                    })),
                    None,
                );
            }
            "get_available_models" => {
                respond(
                    "get_available_models",
                    true,
                    Some(json!({
                        "models": [
                            {
                                "id": "claude-sonnet-4",
                                "name": "Claude Sonnet 4",
                                "provider": "anthropic",
                                "contextWindow": 200_000,
                                "reasoning": true
                            },
                            {
                                "id": "gpt-5.4",
                                "name": "GPT-5.4",
                                "provider": "openai",
                                "contextWindow": 400_000,
                                "reasoning": true
                            }
                        ]
                    })),
                    None,
                );
            }
            "get_available_thinking_levels" => {
                let levels = if model_id == "gpt-5.4" {
                    json!(["off", "low", "medium", "high", "xhigh"])
                } else {
                    json!(["off", "minimal", "low", "medium", "high"])
                };
                respond(
                    "get_available_thinking_levels",
                    true,
                    Some(json!({ "levels": levels })),
                    None,
                );
            }
            "get_commands" => {
                respond(
                    "get_commands",
                    true,
                    Some(json!({
                        "commands": [
                            {"name": "fix-tests", "description": "Fix failing tests", "source": "prompt"},
                            {"name": "skill:audit", "description": "Audit repo", "source": "skill"}
                        ]
                    })),
                    None,
                );
            }
            "get_session_stats" => {
                respond(
                    "get_session_stats",
                    true,
                    Some(json!({
                        "sessionFile": session_file,
                        "sessionId": session_id,
                        "cost": cost,
                        "contextUsage": {
                            "tokens": context_tokens,
                            "contextWindow": context_window,
                            "percent": context_percent
                        }
                    })),
                    None,
                );
            }
            "get_messages" => {
                saw_get_messages = true;
                respond("get_messages", true, Some(json!({ "messages": [] })), None);
            }
            "set_model" => {
                let req_provider = cmd["provider"].as_str().unwrap_or("");
                let req_model = cmd["modelId"].as_str().unwrap_or("");
                if req_provider == "openai" && req_model == "gpt-5.4" {
                    provider = "openai".into();
                    model_id = "gpt-5.4".into();
                    model_name = "GPT-5.4".into();
                    context_window = 400_000;
                    respond(
                        "set_model",
                        true,
                        Some(json!({
                            "id": model_id,
                            "name": model_name,
                            "provider": provider,
                            "contextWindow": context_window,
                        })),
                        None,
                    );
                } else {
                    respond("set_model", false, None, Some("Model not found"));
                }
            }
            "set_thinking_level" => {
                let level = cmd["level"].as_str().unwrap_or("").to_owned();
                thinking_level = level;
                respond("set_thinking_level", true, None, None);
            }
            "compact" => {
                context_tokens = Some(4_000);
                context_percent = Some(1.0);
                cost += 0.02;
                respond(
                    "compact",
                    true,
                    Some(json!({
                        "summary": "Compacted context",
                        "firstKeptEntryId": "e1",
                        "tokensBefore": 50_000,
                        "estimatedTokensAfter": 4_000
                    })),
                    None,
                );
            }
            "prompt" => {
                let msg = cmd["message"].as_str().unwrap_or("").to_owned();
                let image_count = cmd["images"].as_array().map_or(0, Vec::len);
                if msg == "/handled" {
                    respond(
                        "prompt",
                        true,
                        Some(json!({ "disposition": "handled" })),
                        None,
                    );
                    continue;
                }
                respond(
                    "prompt",
                    true,
                    Some(json!({ "disposition": "started" })),
                    None,
                );
                emit(&json!({"type": "agent_start"}));
                emit(&json!({"type": "turn_start"}));

                if msg == "full_run" {
                    // Emit thinking + text containing raw Unicode U+2028 & U+2029 separators!
                    emit(&json!({
                        "type": "message_update",
                        "usage": {},
                        "assistantMessageEvent": {
                            "type": "thinking_delta",
                            "contentIndex": 0,
                            "delta": "reasoning\u{2028}step\u{2029}1"
                        }
                    }));
                    emit(&json!({
                        "type": "message_update",
                        "usage": {},
                        "assistantMessageEvent": {
                            "type": "text_delta",
                            "contentIndex": 1,
                            "delta": format!("images={image_count}\u{2028}resumed={:?}\u{2029}msgs={saw_get_messages}", resumed_session)
                        }
                    }));

                    // Stream the tool call before extension UI approval (just like real Pi),
                    // so PiHost snapshots `file.txt` deterministically before execution.
                    emit(&json!({
                        "type": "message_update",
                        "usage": {},
                        "assistantMessageEvent": {
                            "type": "toolcall_start",
                            "contentIndex": 2,
                            "id": "call-write-1",
                            "toolName": "write"
                        }
                    }));
                    emit(&json!({
                        "type": "message_update",
                        "usage": {},
                        "assistantMessageEvent": {
                            "type": "toolcall_delta",
                            "contentIndex": 2,
                            "delta": "{\"path\":\"file.txt\"}"
                        }
                    }));
                    emit(&json!({
                        "type": "message_update",
                        "usage": {},
                        "assistantMessageEvent": {
                            "type": "toolcall_end",
                            "contentIndex": 2,
                            "toolCall": {
                                "id": "call-write-1",
                                "name": "write",
                                "arguments": {"path": "file.txt", "content": "before\npi-edited\n"}
                            }
                        }
                    }));

                    // Wait for live steer, follow_up, and extension UI dialog while streaming!
                    emit(&json!({
                        "type": "extension_ui_request",
                        "id": "ui-confirm-1",
                        "method": "confirm",
                        "title": "Allow edit?",
                        "message": "Modify file.txt"
                    }));

                    let mut saw_steer: Option<String> = None;
                    let mut saw_followup: Option<String> = None;
                    let mut confirmed = false;
                    let mut selected_opt: Option<String> = None;

                    while let Some(next) = read_cmd(&mut reader, &mut buf) {
                        match next["type"].as_str().unwrap_or("") {
                            "steer" => {
                                saw_steer = next["message"].as_str().map(str::to_owned);
                                emit(&json!({
                                    "id": next["id"],
                                    "type": "response",
                                    "command": "steer",
                                    "success": true,
                                    "data": {"disposition": "queued"}
                                }));
                            }
                            "follow_up" => {
                                saw_followup = next["message"].as_str().map(str::to_owned);
                                emit(&json!({
                                    "id": next["id"],
                                    "type": "response",
                                    "command": "follow_up",
                                    "success": true,
                                    "data": {"disposition": "queued"}
                                }));
                            }
                            "extension_ui_response" if next["id"] == "ui-confirm-1" => {
                                confirmed = next["confirmed"].as_bool().unwrap_or(false);
                                // Now send a select dialog too
                                emit(&json!({
                                    "type": "extension_ui_request",
                                    "id": "ui-select-2",
                                    "method": "select",
                                    "title": "Choose mode",
                                    "options": ["Proceed", "Block"]
                                }));
                            }
                            "extension_ui_response" if next["id"] == "ui-select-2" => {
                                selected_opt = next["value"].as_str().map(str::to_owned);
                                if saw_steer.is_some() && saw_followup.is_some() {
                                    break;
                                }
                            }
                            _ => {}
                        }
                        if confirmed
                            && selected_opt.is_some()
                            && saw_steer.is_some()
                            && saw_followup.is_some()
                        {
                            break;
                        }
                    }

                    // Execute a `write` tool that edits file.txt so PiHost emits DiffGenerated!
                    let target = PathBuf::from("file.txt");
                    emit(&json!({
                        "type": "tool_execution_start",
                        "toolCallId": "call-write-1",
                        "toolName": "write",
                        "args": {"path": "file.txt", "content": "before\npi-edited\n"}
                    }));
                    fs::write(&target, "before\npi-edited\n").unwrap();
                    emit(&json!({
                        "type": "tool_execution_end",
                        "toolCallId": "call-write-1",
                        "toolName": "write",
                        "result": {"content": [{"type": "text", "text": "wrote file.txt"}]},
                        "isError": false
                    }));

                    emit(&json!({
                        "type": "message_update",
                        "usage": {},
                        "assistantMessageEvent": {
                            "type": "text_delta",
                            "contentIndex": 2,
                            "delta": format!("|steer={:?}|follow={:?}|confirm={confirmed}|select={:?}", saw_steer, saw_followup, selected_opt)
                        }
                    }));
                    context_tokens = Some(28_000);
                    context_percent = Some(7.0);
                    cost += 0.15;
                    emit(&json!({
                        "type": "message_end",
                        "message": {
                            "role": "assistant",
                            "stopReason": "stop",
                            "usage": {
                                "input": 1200,
                                "output": 340,
                                "cacheRead": 500,
                                "cacheWrite": 100
                            }
                        }
                    }));
                    emit(&json!({"type": "agent_end", "messages": [], "willRetry": false}));
                    emit(&json!({"type": "agent_settled", "aborted": false}));
                } else if msg == "wait_cancel" {
                    emit(&json!({
                        "type": "message_update",
                        "usage": {},
                        "assistantMessageEvent": {
                            "type": "text_delta",
                            "contentIndex": 0,
                            "delta": "waiting..."
                        }
                    }));
                    let mut saw_clear = false;
                    while let Some(next) = read_cmd(&mut reader, &mut buf) {
                        match next["type"].as_str().unwrap_or("") {
                            "clear_queue" => {
                                saw_clear = true;
                                emit(&json!({
                                    "id": next["id"],
                                    "type": "response",
                                    "command": "clear_queue",
                                    "success": true,
                                    "data": {"steering": [], "followUp": []}
                                }));
                            }
                            "abort" => {
                                emit(&json!({
                                    "id": next["id"],
                                    "type": "response",
                                    "command": "abort",
                                    "success": true
                                }));
                                emit(&json!({
                                    "type": "message_end",
                                    "message": {
                                        "role": "assistant",
                                        "stopReason": if saw_clear { "aborted" } else { "error" }
                                    }
                                }));
                                emit(&json!({"type": "agent_settled", "aborted": saw_clear}));
                                break;
                            }
                            _ => {}
                        }
                    }
                } else {
                    emit(&json!({
                        "type": "message_update",
                        "usage": {},
                        "assistantMessageEvent": {
                            "type": "text_delta",
                            "contentIndex": 0,
                            "delta": format!("resumed={:?}|msgs={saw_get_messages}", resumed_session)
                        }
                    }));
                    emit(&json!({
                        "type": "message_end",
                        "message": {"role": "assistant", "stopReason": "stop"}
                    }));
                    emit(&json!({"type": "agent_settled", "aborted": false}));
                }
            }
            "clear_queue" => {
                respond(
                    "clear_queue",
                    true,
                    Some(json!({"steering": [], "followUp": []})),
                    None,
                );
            }
            "abort" => {
                respond("abort", true, None, None);
            }
            other => {
                respond(other, false, None, Some("unsupported command"));
            }
        }
    }
}
