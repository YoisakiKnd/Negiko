//! Trusted local JSONL server. stdout belongs exclusively to JSON-RPC, never
//! to the child. Cap request, source and subprocess buffers independently.
use anyhow::{Context, Result, bail, ensure};
use negiko_node::savings;
use negiko_toksave::{
    SessionFileTracker, TokenSavingsLedger, compress_command_output, estimate_tokens,
    skeletonize_code,
};
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader};
const LIMIT: u64 = 8 * 1024 * 1024;
#[derive(Default)]
struct Session {
    computers: negiko_node::computer::ComputerSessionManager,
    browsers: negiko_node::browser::BrowserSessionManager,
    files: SessionFileTracker,
    ledger: TokenSavingsLedger,
    turn: u64,
}
fn tools() -> Value {
    let mut catalog = json!({"tools":[
        {"name":"toksave_exec","description":"Execute a program without a shell, returning compressed output and exit status.","inputSchema":{"type":"object","properties":{"command":{"type":"string"},"args":{"type":"array","items":{"type":"string"}},"cwd":{"type":"string"},"budget_tokens":{"type":"integer","minimum":1}},"required":["command"]}},
        {"name":"toksave_read","description":"Read UTF-8 source, or an inclusive 1-based line range. Large files show a symbol map.","inputSchema":{"type":"object","properties":{"path":{"type":"string"},"start_line":{"type":"integer","minimum":1},"end_line":{"type":"integer","minimum":1},"force_full":{"type":"boolean"}},"required":["path"]}},
        {"name":"toksave_stats","description":"Show current session and cumulative estimated savings.","inputSchema":{"type":"object","properties":{}}}
    ]});
    catalog["tools"].as_array_mut().unwrap().extend(
        negiko_protocol::browser_tools()
            .into_iter()
            .chain(
                negiko_protocol::computer_tools()
                    .into_iter()
                    .filter(|t| !matches!(t.name.as_str(), "computer_launch_app" | "computer_act")),
            )
            .map(|t| json!({"name":t.name,"description":t.description,"inputSchema":t.parameters})),
    );
    catalog
}
async fn bounded(reader: impl AsyncRead + Unpin) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader.take(LIMIT + 1).read_to_end(&mut bytes).await?;
    ensure!(
        bytes.len() <= LIMIT as usize,
        "8 MiB tool output limit exceeded"
    );
    Ok(bytes)
}
fn positive(args: &Value, key: &str, default: u64) -> Result<u64> {
    match args.get(key) {
        Some(v) => v
            .as_u64()
            .filter(|n| *n > 0)
            .context("positive integer required"),
        None => Ok(default),
    }
}
impl Session {
    async fn computer(&mut self, dir: &Path, name: &str, args: Value) -> Result<Value> {
        let (session_id, out) = self.computers.tool(name, args).await?;
        if let Some(data) = out.png_base64 {
            return Ok(json!({"content":[{"type":"image","mimeType":"image/png","data":data}]}));
        }
        let failed = out.error.is_some() || out.gate.is_some();
        let mut text = if let Some(report) = out.doctor {
            serde_json::to_string(&report)?
        } else if let Some(apps) = out.apps {
            serde_json::to_string(&apps)?
        } else {
            out.text
        };
        if name == "computer_snapshot"
            && let Some(id) = session_id
        {
            text = format!("session_id={id}\n{text}");
        }
        if failed {
            text.push_str(&format!(
                "\n{}",
                json!({"gate":out.gate,"error":out.error,"completed_steps":out.completed_steps})
            ));
        }
        self.credit(dir, out.raw_ax_tokens, &text);
        Ok(json!({"content":[{"type":"text","text":text}],"isError":failed}))
    }
    async fn browser(&mut self, dir: &Path, name: &str, args: Value) -> Result<Value> {
        let (id, out) = self.browsers.tool(name, args).await?;
        if let Some(data) = out.webp_base64 {
            return Ok(json!({"content":[{"type":"image","mimeType":"image/webp","data":data}]}));
        }
        let failed = out.error.is_some() || out.gate.is_some();
        let mut text = out.text;
        if name == "browser_open" {
            text = format!("session_id={id}\n{text}");
        }
        if failed {
            text.push_str(&format!(
                "\n{}",
                json!({"gate":out.gate,"error":out.error,"completed_steps":out.completed_steps})
            ));
        }
        self.credit(dir, out.raw_tokens, &text);
        Ok(json!({"content":[{"type":"text","text":text}],"isError":failed}))
    }
    fn credit(&self, dir: &Path, raw: u64, text: &str) {
        if raw != 0 {
            let delta = TokenSavingsLedger::default();
            delta.record_tool(raw, estimate_tokens(text), false);
            self.ledger.merge(delta.snapshot());
            if let Err(e) = savings::append(dir, delta.snapshot()) {
                eprintln!("ledger: {e}");
            }
        }
    }
    async fn call(&mut self, dir: &Path, name: &str, args: &Value) -> Result<(String, bool)> {
        let delta = TokenSavingsLedger::default();
        let result = match name {
            "toksave_stats" => {
                let session = self.ledger.snapshot();
                let cumulative = savings::cumulative(dir)?;
                let report = json!({"session":session,"cumulative":cumulative,
                    "session_saved":session.total_saved_tokens(),"total_saved":cumulative.total_saved_tokens()});
                return Ok((report.to_string(), false));
            }
            "toksave_read" => {
                let path = std::fs::canonicalize(args["path"].as_str().context("path required")?)?;
                ensure!(path.is_file(), "not a regular file");
                let path = path.to_str().context("invalid path")?;
                let bytes = bounded(tokio::fs::File::open(path).await?).await?;
                let source = String::from_utf8(bytes)?;
                let start = positive(args, "start_line", 1)?;
                let end = positive(args, "end_line", u64::MAX)?;
                ensure!(start <= end, "invalid line range");
                let force = args
                    .get("force_full")
                    .map(|v| v.as_bool().context("force_full must be boolean"))
                    .transpose()?
                    .unwrap_or(false);
                let narrow = args.get("start_line").is_some() || args.get("end_line").is_some();
                let text = source
                    .split_inclusive('\n')
                    .skip((start - 1) as usize)
                    .take((end - start + 1) as usize)
                    .collect::<String>();
                self.turn += 1;
                // Bound hash history even in a long-lived external agent.
                if self.turn.is_multiple_of(4096) {
                    self.files = SessionFileTracker::default();
                }
                let mut output = self.files.read(
                    path,
                    &format!("{start}:{end}:{narrow}"),
                    &text,
                    self.turn,
                    force,
                );
                let hit = text != output;
                if !force && !hit && !narrow {
                    output = skeletonize_code(path, &text, 260);
                }
                let raw = estimate_tokens(&text);
                if estimate_tokens(&output) > raw {
                    output.clone_from(&text);
                }
                delta.record_tool(raw, estimate_tokens(&output), hit && output != text);
                (output, false)
            }
            "toksave_exec" => {
                let program = args["command"].as_str().context("command required")?;
                let argv: Vec<String> = args
                    .get("args")
                    .cloned()
                    .map(serde_json::from_value)
                    .transpose()?
                    .unwrap_or_default();
                let budget = positive(args, "budget_tokens", 4096)?;
                let mut cmd = tokio::process::Command::new(program);
                if let Some(cwd) = args.get("cwd") {
                    cmd.current_dir(cwd.as_str().context("invalid cwd")?);
                }
                let mut child = cmd
                    .args(&argv)
                    .kill_on_drop(true)
                    .stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()?;
                let stdout = child.stdout.take().unwrap();
                let stderr = child.stderr.take().unwrap();
                let wait = async { Ok::<_, anyhow::Error>(child.wait().await?) };
                let (status, mut bytes, err) =
                    tokio::time::timeout(Duration::from_secs(120), async {
                        tokio::try_join!(wait, bounded(stdout), bounded(stderr))
                    })
                    .await
                    .context("command timed out")??;
                if !bytes.is_empty() && !bytes.ends_with(b"\n") && !err.is_empty() {
                    bytes.push(b'\n');
                }
                bytes.extend(err);
                let hint = format!("{program} {}", argv.join(" "));
                let out =
                    compress_command_output(Some(&hint), &String::from_utf8_lossy(&bytes), budget);
                delta.record_tool(out.raw_tokens, out.compressed_tokens, false);
                #[cfg(unix)]
                let code = {
                    use std::os::unix::process::ExitStatusExt;
                    status
                        .code()
                        .unwrap_or_else(|| 128 + status.signal().unwrap_or(1))
                };
                #[cfg(not(unix))]
                let code = status.code().unwrap_or(1);
                (
                    format!("{}\n[exit_code: {code}]", out.text),
                    !status.success(),
                )
            }
            _ => bail!("unknown tool"),
        };
        self.ledger.merge(delta.snapshot());
        if let Err(e) = savings::append(dir, delta.snapshot()) {
            eprintln!("ledger: {e}");
        }
        Ok(result)
    }
}
fn error(id: Value, code: i32, msg: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":msg}})
}
pub async fn run(dir: &Path) -> Result<()> {
    let mut session = Session::default();
    let mut initialized = false;
    let mut input = BufReader::new(tokio::io::stdin());
    let mut output = tokio::io::stdout();
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = (&mut input)
            .take(1024 * 1024 + 1)
            .read_until(b'\n', &mut line)
            .await?;
        if n == 0 {
            break;
        }
        ensure!(n <= 1024 * 1024, "oversized MCP request");
        let response = match serde_json::from_slice::<Value>(&line) {
            Err(_) => error(Value::Null, -32700, "parse error"),
            Ok(r)
                if r["jsonrpc"] != "2.0"
                    || !r["method"].is_string()
                    || r.get("id")
                        .is_some_and(|v| !v.is_string() && !v.is_number() && !v.is_null()) =>
            {
                error(Value::Null, -32600, "invalid request")
            }
            Ok(r) if r.get("id").is_none() => continue,
            Ok(r) => {
                let id = &r["id"];
                let success = |result: Value| json!({"jsonrpc":"2.0","id":id,"result":result});
                match r["method"].as_str().unwrap() {
                    "initialize" => {
                        initialized = true;
                        success(
                            json!({"protocolVersion":"2024-11-05","serverInfo":{"name":"negiko-toksave","version":env!("CARGO_PKG_VERSION")},"capabilities":{"tools":{}}}),
                        )
                    }
                    "ping" => success(json!({})),
                    "tools/list" | "tools/call" if !initialized => {
                        error(id.clone(), -32002, "initialize required")
                    }
                    "tools/list" => success(tools()),
                    "tools/call"
                        if !tools()["tools"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|t| t["name"] == r["params"]["name"])
                            || r["params"].get("arguments").is_some_and(|a| !a.is_object()) =>
                    {
                        error(id.clone(), -32602, "invalid tool or arguments")
                    }
                    "tools/call"
                        if r["params"]["name"].as_str().is_some_and(|s| {
                            s.starts_with("browser_") || s.starts_with("computer_")
                        }) =>
                    {
                        let params = &r["params"];
                        let name = params["name"].as_str().unwrap();
                        let args = params["arguments"].clone();
                        let result = if name.starts_with("computer_") {
                            session.computer(dir, name, args).await
                        } else {
                            session.browser(dir, name, args).await
                        };
                        success(result.unwrap_or_else(|e|json!({"content":[{"type":"text","text":e.to_string()}],"isError":true})))
                    }
                    "tools/call" => {
                        let params = &r["params"];
                        let name = params["name"].as_str().unwrap_or_default();
                        let (text, failed) = session
                            .call(dir, name, &params["arguments"])
                            .await
                            .unwrap_or_else(|e| (e.to_string(), true));
                        success(json!({"content":[{"type":"text","text":text}],"isError":failed}))
                    }
                    _ => error(id.clone(), -32601, "method not found"),
                }
            }
        };
        let mut data = serde_json::to_vec(&response)?;
        data.push(b'\n');
        output.write_all(&data).await?;
        output.flush().await?;
    }
    Ok(())
}
