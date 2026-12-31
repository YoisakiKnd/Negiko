//! Stdio and HTTP MCP JSON-RPC 2.0 client for tool discovery and execution.
use crate::config::enriched_path;
use anyhow::{Context, Result, anyhow, bail, ensure};
use negiko_protocol::{McpServerDefinition, McpToolSpec, McpTransport};
use reqwest::header::{ACCEPT, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue};
use serde_json::{Value, json};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

const MCP_TIMEOUT: Duration = Duration::from_secs(30);
const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

#[cfg(unix)]
struct Group(rustix::process::Pid);
#[cfg(unix)]
impl Drop for Group {
    fn drop(&mut self) {
        let _ = rustix::process::kill_process_group(self.0, rustix::process::Signal::KILL);
    }
}

pub(crate) async fn list_tools(server: &McpServerDefinition) -> Result<Vec<McpToolSpec>> {
    let result = tokio::time::timeout(MCP_TIMEOUT, rpc_session(server, "tools/list", json!({})))
        .await
        .map_err(|_| anyhow!("MCP tools/list timed out for {}", server.id))??;
    let items = result["tools"]
        .as_array()
        .context("MCP tools/list response missing tools array")?;
    let mut specs = Vec::with_capacity(items.len());
    for item in items {
        let Some(name) = item["name"].as_str() else {
            continue;
        };
        let description = item["description"].as_str().map(str::to_owned);
        let input_schema = item
            .get("inputSchema")
            .or_else(|| item.get("input_schema"))
            .cloned()
            .unwrap_or_else(|| json!({"type": "object", "properties": {}}));
        specs.push(McpToolSpec {
            server_id: server.id.clone(),
            name: name.to_owned(),
            description,
            input_schema: negiko_toksave::canonicalize_json_keys(&input_schema),
        });
    }
    specs.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(specs)
}

pub(crate) async fn call_tool(
    server: &McpServerDefinition,
    tool_name: &str,
    arguments: Value,
    savings: &crate::savings::Savings,
) -> Result<(String, bool)> {
    ensure!(!tool_name.trim().is_empty(), "empty MCP tool name");
    let params = json!({
        "name": tool_name,
        "arguments": arguments,
    });
    let result = tokio::time::timeout(MCP_TIMEOUT, rpc_session(server, "tools/call", params))
        .await
        .map_err(|_| anyhow!("MCP tools/call timed out for {}", server.id))??;
    let is_error = result["isError"].as_bool().unwrap_or(false);
    let content = if let Some(items) = result["content"].as_array() {
        let parts: Vec<String> = items
            .iter()
            .filter_map(|item| {
                item["text"]
                    .as_str()
                    .map(str::to_owned)
                    .or_else(|| serde_json::to_string(item).ok())
            })
            .collect();
        parts.join("\n")
    } else if let Some(text) = result["content"].as_str() {
        text.to_owned()
    } else {
        result.to_string()
    };
    let content = if is_error {
        content
    } else {
        savings.compress(None, &content).await
    };
    Ok((content, is_error))
}

async fn rpc_session(server: &McpServerDefinition, method: &str, params: Value) -> Result<Value> {
    match &server.transport {
        McpTransport::Stdio { command, args, env } => {
            stdio_session(command, args, env, method, params).await
        }
        McpTransport::Http { url, headers } => http_session(url, headers, method, params).await,
    }
}

async fn stdio_session(
    command: &str,
    args: &[String],
    env: &std::collections::BTreeMap<String, String>,
    method: &str,
    params: Value,
) -> Result<Value> {
    let mut cmd = Command::new(command);
    cmd.args(args)
        .env("PATH", enriched_path())
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd
        .spawn()
        .with_context(|| format!("failed to spawn MCP server {command}"))?;
    #[cfg(unix)]
    let _group = Group(
        rustix::process::Pid::from_raw(child.id().context("missing MCP pid")? as i32)
            .context("invalid MCP pid")?,
    );
    let mut stdin = child.stdin.take().context("missing MCP stdin")?;
    let stdout = child.stdout.take().context("missing MCP stdout")?;
    let mut stderr = child.stderr.take().context("missing MCP stderr")?;

    // Drain stderr continuously so verbose MCP servers never stall.
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        let _ = (&mut stderr).take(4096).read_to_end(&mut buf).await;
        let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
        String::from_utf8_lossy(&buf).into_owned()
    });

    let mut reader = BufReader::new(stdout);
    let mut line_buf = Vec::with_capacity(4096);

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": { "name": "negiko", "version": "0.1.0" }
        }
    });
    write_jsonl(&mut stdin, &init_req).await?;
    let init_res = read_response(&mut reader, &mut line_buf, 1).await;
    if let Err(err) = init_res {
        drop(stdin);
        let _ = child.start_kill();
        let _ = child.wait().await;
        let diag = stderr_task.await.unwrap_or_default();
        return Err(if diag.trim().is_empty() {
            err
        } else {
            err.context(format!("MCP stderr: {}", diag.trim()))
        });
    }

    let initialized = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    write_jsonl(&mut stdin, &initialized).await?;

    let req = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": method,
        "params": params,
    });
    write_jsonl(&mut stdin, &req).await?;
    let response = read_response(&mut reader, &mut line_buf, 2).await;

    drop(stdin);
    let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
    let _ = child.start_kill();
    let _ = child.wait().await;
    stderr_task.abort();
    response
}

async fn write_jsonl(stdin: &mut tokio::process::ChildStdin, value: &Value) -> Result<()> {
    let mut bytes = serde_json::to_vec(value)?;
    bytes.push(b'\n');
    stdin.write_all(&bytes).await?;
    stdin.flush().await?;
    Ok(())
}

async fn read_response(
    reader: &mut BufReader<tokio::process::ChildStdout>,
    buf: &mut Vec<u8>,
    expected_id: u64,
) -> Result<Value> {
    loop {
        buf.clear();
        let n = reader.read_until(b'\n', buf).await?;
        ensure!(n > 0, "MCP server closed stdout before responding");
        if buf.last() == Some(&b'\n') {
            buf.pop();
        }
        if buf.last() == Some(&b'\r') {
            buf.pop();
        }
        if buf.iter().all(|b| b.is_ascii_whitespace()) {
            continue;
        }
        let Ok(msg) = serde_json::from_slice::<Value>(buf) else {
            continue;
        };
        if msg.get("id").and_then(Value::as_u64) != Some(expected_id) {
            continue;
        }
        return extract_jsonrpc_result(msg);
    }
}

async fn http_session(
    url: &str,
    headers: &std::collections::BTreeMap<String, String>,
    method: &str,
    params: Value,
) -> Result<Value> {
    let mut header_map = HeaderMap::new();
    header_map.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    header_map.insert(
        ACCEPT,
        HeaderValue::from_static("application/json, text/event-stream"),
    );
    for (k, v) in headers {
        let name = HeaderName::from_bytes(k.as_bytes()).context("invalid MCP header name")?;
        let val = HeaderValue::from_str(v).context("invalid MCP header value")?;
        header_map.insert(name, val);
    }
    let client = reqwest::Client::builder()
        .timeout(MCP_TIMEOUT)
        .default_headers(header_map)
        .build()?;

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": { "name": "negiko", "version": "0.1.0" }
        }
    });
    let init_resp = client.post(url).json(&init_req).send().await?;
    ensure!(
        init_resp.status().is_success(),
        "MCP HTTP initialize failed: HTTP {}",
        init_resp.status().as_u16()
    );
    let session_id = init_resp
        .headers()
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let init_ct = init_resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let init_body = init_resp.text().await?;
    let _ = parse_http_jsonrpc(&init_ct, &init_body, 1)?;

    let mut notif = client.post(url).json(&json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    }));
    if let Some(ref sid) = session_id {
        notif = notif.header("mcp-session-id", sid);
    }
    let _ = notif.send().await;

    let mut call = client.post(url).json(&json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": method,
        "params": params,
    }));
    if let Some(ref sid) = session_id {
        call = call.header("mcp-session-id", sid);
    }
    let resp = call.send().await?;
    ensure!(
        resp.status().is_success(),
        "MCP HTTP {method} failed: HTTP {}",
        resp.status().as_u16()
    );
    let ct = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let body = resp.text().await?;
    parse_http_jsonrpc(&ct, &body, 2)
}

fn parse_http_jsonrpc(content_type: &str, body: &str, expected_id: u64) -> Result<Value> {
    if content_type
        .to_ascii_lowercase()
        .contains("text/event-stream")
    {
        for line in body.lines() {
            if let Some(data) = line.strip_prefix("data:") {
                let trimmed = data.trim();
                if let Ok(msg) = serde_json::from_str::<Value>(trimmed)
                    && msg.get("id").and_then(Value::as_u64) == Some(expected_id)
                {
                    return extract_jsonrpc_result(msg);
                }
            }
        }
        bail!("MCP SSE response did not contain JSON-RPC id {expected_id}");
    }
    let msg: Value = serde_json::from_str(body).context("invalid MCP JSON-RPC HTTP response")?;
    extract_jsonrpc_result(msg)
}

fn extract_jsonrpc_result(msg: Value) -> Result<Value> {
    if let Some(err) = msg.get("error").filter(|v| !v.is_null()) {
        let message = err["message"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| err.to_string());
        bail!("MCP error: {message}");
    }
    msg.get("result")
        .cloned()
        .context("MCP response missing result")
}
