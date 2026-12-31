//! Minimal deterministic stdio MCP JSON-RPC 2.0 server for Stage 2 integration tests.
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};

fn send(v: &Value) {
    let mut out = io::stdout().lock();
    let line = serde_json::to_string(v).unwrap();
    out.write_all(line.as_bytes()).unwrap();
    out.write_all(b"\n").unwrap();
    out.flush().unwrap();
}

fn main() {
    eprintln!("mcp_probe starting on stdio");
    let prefix = std::env::var("MCP_PROBE_PREFIX").unwrap_or_else(|_| "echo".into());
    let stdin = io::stdin();
    let mut reader = io::BufReader::new(stdin.lock());
    let mut buf = Vec::new();
    let mut initialized = false;

    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf).unwrap_or(0);
        if n == 0 {
            break;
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
        let Ok(req) = serde_json::from_slice::<Value>(&buf) else {
            continue;
        };
        let id = req.get("id").cloned();
        match req["method"].as_str().unwrap_or("") {
            "initialize" => {
                send(&json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "protocolVersion": "2024-11-05",
                        "capabilities": { "tools": {} },
                        "serverInfo": { "name": "mcp_probe", "version": "1.0.0" }
                    }
                }));
            }
            "notifications/initialized" => {
                initialized = true;
            }
            "ping" => send(&json!({"jsonrpc":"2.0","id":id,"result":{}})),
            "resources/list" => send(
                &json!({"jsonrpc":"2.0","id":id,"result":{"resources":[{"uri":"mock://source","name":"source"}]}}),
            ),
            "resources/read" => send(
                &json!({"jsonrpc":"2.0","id":id,"result":{"contents":[{"uri":req["params"]["uri"],"text":"line of content\n".repeat(300)}]}}),
            ),
            "prompts/list" => {
                send(&json!({"jsonrpc":"2.0","id":id,"result":{"prompts":[{"name":"greet"}]}}))
            }
            "prompts/get" => send(
                &json!({"jsonrpc":"2.0","id":id,"result":{"messages":[{"role":"user","content":{"type":"text","text":req["params"]["arguments"]["name"]}}]}}),
            ),
            "tools/list" => {
                send(&json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "tools": [{
                            "name": "ping",
                            "description": "Return a prefixed greeting",
                            "inputSchema": {
                                "type": "object",
                                "properties": { "text": { "type": "string" } },
                                "required": ["text"]
                            }
                        }]
                    }
                }));
            }
            "tools/call" => {
                let name = req["params"]["name"].as_str().unwrap_or("");
                let text = req["params"]["arguments"]["text"]
                    .as_str()
                    .unwrap_or("empty");
                if name == "ping" {
                    send(&json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{
                                "type": "text",
                                "text": format!("{prefix}:{text}:init={initialized}")
                            }],
                            "isError": false
                        }
                    }));
                } else {
                    send(&json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": "unknown tool" }],
                            "isError": true
                        }
                    }));
                }
            }
            _ => {
                if let Some(id) = id {
                    send(&json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": { "code": -32601, "message": "method not found" }
                    }));
                }
            }
        }
    }
}
