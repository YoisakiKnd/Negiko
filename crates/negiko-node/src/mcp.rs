//! Stdio and HTTP MCP JSON-RPC 2.0 client for tool discovery and execution.
use crate::config::enriched_path;
use crate::secrets_vault::{Redactions, SecretsVault, variables};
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
pub(crate) struct Group(pub(crate) rustix::process::Pid);
#[cfg(unix)]
impl Drop for Group {
    fn drop(&mut self) {
        let _ = rustix::process::kill_process_group(self.0, rustix::process::Signal::KILL);
    }
}

pub(crate) async fn list_tools(
    slot: Slot,
    server: &McpServerDefinition,
) -> Result<Vec<McpToolSpec>> {
    let items = slot.lock().await.list(server, "tools").await?;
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
    slot: Slot,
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
    let result = slot
        .lock()
        .await
        .request(server, "tools/call", params)
        .await?;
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
    let content =
        if is_error || matches!(tool_name, "toksave_read" | "toksave_exec" | "toksave_stats") {
            content
        } else {
            savings.compress(None, &content).await
        };
    Ok((content, is_error))
}

use crate::{NodeHandle, Origin};
use negiko_protocol::ControlOp as Op;
use negiko_toksave::{
    SessionFileTracker, TokenSavingsLedger, compress_command_output, estimate_tokens,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Instant,
};
const MAX_RESPONSE: usize = 8 * 1024 * 1024;
type Slot = Arc<tokio::sync::Mutex<Session>>;
pub(crate) struct Clients(Mutex<HashMap<(String, bool), Slot>>, SecretsVault);
#[derive(Default)]
pub(crate) struct Session {
    vault: Option<SecretsVault>,
    mask: Redactions,
    process: Option<Process>,
    http: Option<HttpSession>,
    transport: Option<McpTransport>,
    failures: u8,
    opened: Option<Instant>,
    reads: SessionFileTracker,
    turn: u64,
}
struct Process {
    #[cfg(unix)]
    _group: Group,
    child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    reader: BufReader<tokio::process::ChildStdout>,
    next: u64,
}
impl Clients {
    pub fn new(vault: SecretsVault) -> Self {
        Self(Mutex::default(), vault)
    }
    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }
    pub fn reset(&self, id: &str) {
        self.0.lock().unwrap().retain(|(key, _), _| key != id);
    }
    pub fn slot(&self, origin: Origin, id: &str) -> Slot {
        self.0
            .lock()
            .unwrap()
            .entry((id.into(), origin == Origin::Hub))
            .or_insert_with(|| {
                Arc::new(tokio::sync::Mutex::new(Session {
                    vault: (origin == Origin::Local).then(|| self.1.clone()),
                    ..Session::default()
                }))
            })
            .clone()
    }
}
#[derive(Debug)]
struct RemoteError(String);
impl std::fmt::Display for RemoteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "MCP error: {}", self.0)
    }
}
impl std::error::Error for RemoteError {}
impl Session {
    async fn request(
        &mut self,
        server: &McpServerDefinition,
        method: &str,
        params: Value,
    ) -> Result<Value> {
        let mut transport = server.transport.clone();
        let mask = Redactions::resolve(variables(&mut transport), self.vault.as_ref())?;
        if self.transport.as_ref() != Some(&server.transport) || self.mask != mask {
            *self = Self {
                vault: self.vault.clone(),
                mask,
                transport: Some(server.transport.clone()),
                ..Default::default()
            };
        }
        if let Some(t) = self.opened {
            ensure!(
                t.elapsed() >= Duration::from_secs(30),
                "MCP circuit open; retry after cooldown"
            );
            self.opened = None;
            self.failures = 0;
        }
        let work = async {
            match &transport {
                McpTransport::Http { url, headers } => {
                    if self.http.is_none() {
                        self.http = Some(http_session(url, headers).await?);
                    }
                    self.http
                        .as_mut()
                        .unwrap()
                        .request(url, method, params)
                        .await
                }
                McpTransport::Stdio { command, args, env } => {
                    // Take ownership through the await. Dropping an interrupted
                    // call drops the child rather than reusing a stale stream.
                    let mut p = match self.process.take() {
                        Some(mut p) => {
                            if p.child.try_wait()?.is_none() {
                                p
                            } else {
                                start(command, args, env).await?
                            }
                        }
                        None => start(command, args, env).await?,
                    };
                    let id = p.next;
                    p.next += 1;
                    write_jsonl(
                        &mut p.stdin,
                        &json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
                    )
                    .await?;
                    let result = read_response(&mut p.reader, &mut Vec::new(), id).await;
                    if result.is_ok() || result.as_ref().is_err_and(|e| e.is::<RemoteError>()) {
                        self.process = Some(p);
                    }
                    result
                }
            }
        };
        let result = tokio::time::timeout(MCP_TIMEOUT, work)
            .await
            .unwrap_or_else(|_| Err(anyhow!("MCP {method} timed out")));
        if result.as_ref().is_err_and(|e| !e.is::<RemoteError>()) {
            self.http = None;
            self.failures += 1;
            if self.failures >= 3 {
                self.opened = Some(Instant::now());
            }
        } else {
            self.failures = 0;
        }
        match result {
            Ok(mut value) => {
                self.mask.json(&mut value);
                Ok(value)
            }
            Err(e) => {
                let mut message = e.to_string();
                self.mask.clean(&mut message);
                bail!("{message}")
            }
        }
    }
    async fn list(&mut self, server: &McpServerDefinition, key: &str) -> Result<Vec<Value>> {
        let mut params = json!({});
        let mut rows = Vec::new();
        let mut size = 0;
        for _ in 0..32 {
            let mut response = self.request(server, &format!("{key}/list"), params).await?;
            size += response.to_string().len();
            ensure!(size <= MAX_RESPONSE, "MCP catalog too large");
            rows.append(response[key].as_array_mut().context("missing MCP list")?);
            let Some(cursor) = response["nextCursor"].as_str().filter(|s| !s.is_empty()) else {
                return Ok(rows);
            };
            params = json!({"cursor":cursor});
        }
        bail!("too many MCP pages")
    }
}
impl NodeHandle {
    pub(crate) async fn mcp_extra(&self, origin: Origin, op: Op) -> Result<Op> {
        let id = match &op {
            Op::LocalMcpResourcesList { server_id }
            | Op::LocalMcpResourceRead { server_id, .. }
            | Op::LocalMcpPromptsList { server_id }
            | Op::LocalMcpPromptGet { server_id, .. }
            | Op::LocalMcpProbe { server_id } => server_id,
            _ => bail!("not an MCP request"),
        };
        let server = self
            .0
            .definitions
            .lock()
            .unwrap()
            .mcp_servers
            .iter()
            .find(|m| m.enabled && m.id == *id)
            .context("unknown or disabled MCP server")?
            .clone();
        if origin == Origin::Hub
            && matches!(
                op,
                Op::LocalMcpResourceRead { .. } | Op::LocalMcpPromptGet { .. }
            )
        {
            self.confirm_program(&format!("MCP read {id}"), std::path::Path::new(id))
                .await?;
            self.authorize(origin)?;
        }
        let slot = self.0.mcp.slot(origin, id);
        let mut client = slot.lock().await;
        match op {
            Op::LocalMcpProbe { .. } => {
                // Reset only this origin, serialized with its existing calls.
                *client = Session {
                    vault: client.vault.clone(),
                    ..Default::default()
                };
                client.request(&server, "ping", json!({})).await?;
                Ok(Op::Ack)
            }
            Op::LocalMcpResourcesList { .. } => Ok(Op::LocalMcpResources {
                resources: client.list(&server, "resources").await?,
            }),
            Op::LocalMcpPromptsList { .. } => Ok(Op::LocalMcpPrompts {
                prompts: client.list(&server, "prompts").await?,
            }),
            Op::LocalMcpPromptGet {
                name, arguments, ..
            } => {
                let arguments = if arguments.is_null() {
                    json!({})
                } else {
                    arguments
                };
                let mut result = client
                    .request(
                        &server,
                        "prompts/get",
                        json!({"name":name,"arguments":arguments}),
                    )
                    .await?;
                Ok(Op::LocalMcpPrompt {
                    description: result["description"].as_str().map(str::to_owned),
                    messages: std::mem::take(
                        result["messages"]
                            .as_array_mut()
                            .context("missing prompt messages")?,
                    ),
                })
            }
            Op::LocalMcpResourceRead { uri, .. } => {
                ensure!(uri.len() <= 4096, "resource URI too long");
                let mut result = client
                    .request(&server, "resources/read", json!({"uri":uri}))
                    .await?;
                let mut contents = std::mem::take(
                    result["contents"]
                        .as_array_mut()
                        .context("missing resource contents")?,
                );
                let ledger = TokenSavingsLedger::default();
                client.turn += 1;
                let turn = client.turn;
                if turn % 256 == 0 {
                    client.reads = Default::default();
                }
                for (i, item) in contents.iter_mut().enumerate() {
                    if let Some(text) = item["text"].as_str().filter(|s| s.len() >= 512) {
                        let raw = estimate_tokens(text);
                        let mut compressed =
                            client.reads.read(&uri, &i.to_string(), text, turn, false);
                        let hit = compressed != text;
                        if !hit && raw > 4096 {
                            compressed = compress_command_output(None, text, 4096).text;
                        }
                        let after = estimate_tokens(&compressed);
                        ledger.record_tool(raw, after.min(raw), hit && after < raw);
                        if after < raw {
                            item["text"] = compressed.into()
                        }
                    }
                }
                self.0.savings.record(None, ledger.snapshot()).await;
                Ok(Op::LocalMcpResource { contents })
            }
            _ => unreachable!(),
        }
    }
}

async fn start(
    command: &str,
    args: &[String],
    env: &std::collections::BTreeMap<String, String>,
) -> Result<Process> {
    let mut cmd = Command::new(command);
    cmd.args(args)
        .env("PATH", enriched_path())
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn().context("failed to spawn MCP server")?;
    #[cfg(unix)]
    let group = Group(
        rustix::process::Pid::from_raw(child.id().context("missing pid")? as i32)
            .context("invalid PID")?,
    );
    let mut stdin = child.stdin.take().context("missing stdin")?;
    let mut reader = BufReader::new(child.stdout.take().context("missing stdout")?);
    write_jsonl(&mut stdin,&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":MCP_PROTOCOL_VERSION,"capabilities":{},"clientInfo":{"name":"negiko","version":"0.1.0"}}})).await?;
    read_response(&mut reader, &mut Vec::new(), 1).await?;
    write_jsonl(
        &mut stdin,
        &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
    )
    .await?;
    Ok(Process {
        #[cfg(unix)]
        _group: group,
        child,
        stdin,
        reader,
        next: 2,
    })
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
        let n = (&mut *reader)
            .take(MAX_RESPONSE as u64 + 1)
            .read_until(b'\n', buf)
            .await?;
        ensure!(n <= MAX_RESPONSE, "MCP frame too large");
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
) -> Result<HttpSession> {
    let mut header_map = HeaderMap::new();
    header_map.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    header_map.insert(
        ACCEPT,
        HeaderValue::from_static("application/json, text/event-stream"),
    );
    for (k, v) in headers {
        let name = HeaderName::from_bytes(k.as_bytes()).context("invalid MCP header name")?;
        let mut val = HeaderValue::from_str(v).context("invalid MCP header value")?;
        val.set_sensitive(true);
        header_map.insert(name, val);
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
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
        .cloned()
        .map(|mut v| {
            v.set_sensitive(true);
            v
        });
    http_result(init_resp, 1).await?;
    let mut notif = client
        .post(url)
        .json(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
    if let Some(sid) = &session_id {
        notif = notif.header("mcp-session-id", sid);
    }
    ensure!(
        notif.send().await?.status().is_success(),
        "MCP initialization notification rejected"
    );
    Ok(HttpSession {
        client,
        session_id,
        next: 2,
    })
}
struct HttpSession {
    client: reqwest::Client,
    session_id: Option<HeaderValue>,
    next: u64,
}
impl HttpSession {
    async fn request(&mut self, url: &str, method: &str, params: Value) -> Result<Value> {
        let id = self.next;
        self.next += 1;
        let mut call = self
            .client
            .post(url)
            .json(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}));
        if let Some(sid) = &self.session_id {
            call = call.header("mcp-session-id", sid);
        }
        let resp = call.send().await?;
        ensure!(
            resp.status().is_success(),
            "MCP HTTP {method} failed: HTTP {}",
            resp.status().as_u16()
        );
        http_result(resp, id).await
    }
}
/// A streamable HTTP server can leave its event stream open after the reply.
/// Consume only complete SSE records, never wait for EOF after a matching ID.
async fn http_result(mut response: reqwest::Response, id: u64) -> Result<Value> {
    let sse = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| s.to_ascii_lowercase().starts_with("text/event-stream"));
    let mut body = Vec::new();
    let mut start = 0;
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            body.len() + chunk.len() <= MAX_RESPONSE,
            "MCP response too large"
        );
        let old = body.len();
        body.extend_from_slice(&chunk);
        if !sse {
            continue;
        }
        for i in old..body.len() {
            if body[i] != b'\n' {
                continue;
            }
            let line = body[start..i]
                .strip_suffix(b"\r")
                .unwrap_or(&body[start..i]);
            start = i + 1;
            if let Some(value) = line.strip_prefix(b"data:") {
                data.extend_from_slice(value);
                data.push(b'\n');
            } else if line.is_empty() && !data.is_empty() {
                if let Ok(msg) = serde_json::from_slice::<Value>(&data)
                    && msg["id"] == id
                {
                    return extract_jsonrpc_result(msg);
                }
                data.clear();
            }
        }
    }
    ensure!(!sse, "MCP stream missing response {id}");
    let msg: Value = serde_json::from_slice(&body).context("invalid MCP JSON-RPC HTTP response")?;
    ensure!(msg["id"] == id, "mismatched MCP response ID");
    extract_jsonrpc_result(msg)
}

fn extract_jsonrpc_result(msg: Value) -> Result<Value> {
    if let Some(err) = msg.get("error").filter(|v| !v.is_null()) {
        let message = err["message"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| err.to_string());
        return Err(RemoteError(message).into());
    }
    msg.get("result")
        .cloned()
        .context("MCP response missing result")
}
