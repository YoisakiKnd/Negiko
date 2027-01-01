#![forbid(unsafe_code)]
mod proxy;
mod service;
use clap::{Parser, Subcommand};
use std::{net::SocketAddr, path::PathBuf};

#[derive(Parser)]
#[command(version)]
struct Cli {
    /// Configuration directory or node.toml path.
    #[arg(long, global = true)]
    config: Option<PathBuf>,
    #[command(subcommand)]
    command: Action,
}

#[derive(Subcommand)]
enum Action {
    /// Report native TUI state to this PTY's local Negiko listener.
    Notify {
        #[arg(long, value_parser = ["waiting_approval", "working", "idle", "done"])]
        state: String,
        #[arg(long)]
        message: Option<String>,
        /// Codex appends an event as a final positional argument.
        #[arg(hide = true)]
        event: Option<String>,
    },
    /// Serve Token Saver tools to a trusted local MCP client over stdio.
    McpProxy,
    /// Manage user autostart. A service-dir override never activates a service.
    Service {
        #[arg(value_enum)]
        action: service::Action,
        #[arg(long)]
        service_dir: Option<PathBuf>,
        #[arg(long)]
        dry_run: bool,
    },
    /// Run a program directly, preserving its status and combining both output streams.
    Exec {
        #[arg(long, default_value_t = 4096)]
        budget: u64,
        #[arg(last=true,required=true,num_args=1..)]
        command: Vec<std::ffi::OsString>,
    },
    /// Cumulative estimates from this configuration's daemon and CLI runs.
    TokStats,
    Start {
        #[arg(long, default_value = "127.0.0.1:0")]
        listen: SocketAddr,
    },
    Pair {
        code: String,
        #[arg(long)]
        hub: String,
    },
    Status,
}

use anyhow::{Context, Result, ensure};
use negiko_node::{NodeHandle, config::ConfigPaths, local_ops::LocalConfirmation};
use std::{
    fs::{self, File},
    io::{IsTerminal, Write},
    path::Path,
    sync::Arc,
};
use tokio::net::TcpListener;

// No proxy, DNS, redirects, or untrusted request path: the session bearer
// token must never leave loopback, even with a malformed environment.
async fn notify(state: &str, message: Option<&str>, event: Option<&str>) -> Result<()> {
    use std::{env, net::Ipv4Addr, time::Duration};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpStream,
        time::timeout,
    };

    if let Some(event) = event {
        let event: serde_json::Value = serde_json::from_str(event)?;
        ensure!(
            state == "idle" && event["type"] == "agent-turn-complete",
            "unsupported notify event"
        );
    }
    let url = env::var("NEGIKO_NOTIFY_URL")?;
    let port: u16 = url
        .strip_prefix("http://127.0.0.1:")
        .and_then(|s| s.strip_suffix("/notify"))
        .context("expected a loopback notification endpoint")?
        .parse()?;
    let token = env::var("NEGIKO_NOTIFY_TOKEN")?;
    let session = env::var("NEGIKO_PTY_SESSION")?;
    for value in [&token, &session] {
        ensure!(
            !value.is_empty()
                && value
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
            "invalid notification environment"
        );
    }
    let body = serde_json::json!({"state":state,"message":message}).to_string();
    ensure!(body.len() <= 8192, "notification too long");
    let request = format!(
        "POST /notify HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nX-Negiko-Pty-Session: {session}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    timeout(Duration::from_secs(3), async {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await?;
        stream.write_all(request.as_bytes()).await?;
        let mut status = [0; 12];
        stream.read_exact(&mut status).await?;
        ensure!(&status == b"HTTP/1.1 204", "notification rejected");
        Ok(())
    })
    .await
    .context("notification timed out")?
}

struct Console(tokio::sync::Mutex<()>);
#[async_trait::async_trait]
impl LocalConfirmation for Console {
    async fn confirm(&self, program: &str, target: &Path) -> bool {
        if !std::io::stdin().is_terminal() {
            return false;
        }
        let _guard = self.0.lock().await;
        let question = format!("Approve launching {program:?} on {target:?}? Type yes: ");
        tokio::task::spawn_blocking(move || {
            eprint!("{question}");
            let mut line = String::new();
            std::io::stdin().read_line(&mut line).is_ok() && line.trim() == "yes"
        })
        .await
        .unwrap_or(false)
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    #[cfg(windows)]
    if std::env::var_os("NEGIKO_AUTH_COOKIE").is_some() {
        return negiko_node::ssh::askpass_helper();
    }
    let cli = Cli::parse();
    let paths = ConfigPaths::resolve(cli.config)?;
    let state = paths.directory.join("negikod.lock");
    match cli.command {
        Action::Notify {
            state,
            message,
            event,
        } => notify(&state, message.as_deref(), event.as_deref()).await?,
        Action::McpProxy => proxy::run(&paths.directory).await?,
        Action::Service {
            action,
            service_dir,
            dry_run,
        } => service::run(&paths, action, service_dir, dry_run)?,
        Action::Exec { budget, command } => {
            use std::io::Read;
            let (mut read, write) = std::io::pipe()?;
            let mut child = std::process::Command::new(&command[0])
                .args(&command[1..])
                .stdout(write.try_clone()?)
                .stderr(write)
                .spawn()?;
            let mut bytes = Vec::new();
            read.read_to_end(&mut bytes)?;
            let status = child.wait()?;
            let hint = command.join(std::ffi::OsStr::new(" "));
            let out = negiko_toksave::compress_command_output(
                Some(&hint.to_string_lossy()),
                &String::from_utf8_lossy(&bytes),
                budget,
            );
            // Preserve the child's status even if a downstream reader closes.
            let mut stdout = std::io::stdout().lock();
            let _ = stdout
                .write_all(out.text.as_bytes())
                .and_then(|_| stdout.flush());
            drop(stdout);
            let ledger = negiko_toksave::TokenSavingsLedger::default();
            ledger.record_tool(out.raw_tokens, out.compressed_tokens, false);
            if let Err(e) = negiko_node::savings::append(&paths.directory, ledger.snapshot()) {
                eprintln!("toksave ledger: {e}");
            }
            #[cfg(unix)]
            let code = {
                use std::os::unix::process::ExitStatusExt;
                status
                    .code()
                    .unwrap_or_else(|| 128 + status.signal().unwrap_or(1))
            };
            #[cfg(not(unix))]
            let code = status.code().unwrap_or(1);
            std::process::exit(code);
        }
        Action::TokStats => {
            let s = negiko_node::savings::cumulative(&paths.directory)?;
            println!(
                "Estimated tokens saved: {} (tools: {}, schemas: {}, dedup hits: {})\nTool tokens: {} raw, {} compressed\nProvider input: {} uncached, {} cache read, {} cache write ({:.2}% hits)",
                s.total_saved_tokens(),
                s.saved_tool_tokens,
                s.lazy_schema_saved_tokens,
                s.dedup_hits,
                s.raw_tool_tokens,
                s.compressed_tool_tokens,
                s.provider_uncached_input_tokens,
                s.provider_cache_read_tokens,
                s.provider_cache_write_tokens,
                s.cache_hit_ratio_bps() as f64 / 100.0
            );
        }
        Action::Pair { code, hub } => {
            let cfg = paths.load_or_init()?;
            let creds = paths
                .claim_pairing_code(&hub, &code, &cfg.node_name, std::env::consts::OS)
                .await?;
            println!("Paired node {}", creds.node_id);
        }
        Action::Status => {
            let cfg = paths.load_or_init()?;
            println!("{} ({:?})", cfg.node_name, cfg.security_mode);
            match paths.credentials()? {
                Some(c) => println!("paired: {}", c.node_id),
                None => println!("unpaired"),
            }
            if state.try_exists()?
                && let Err(std::fs::TryLockError::WouldBlock) = File::options()
                    .read(true)
                    .write(true)
                    .open(&state)?
                    .try_lock()
            {
                println!("running: {}", fs::read_to_string(state)?.trim());
            } else {
                println!("stopped");
            }
        }
        Action::Start { listen } => {
            let cfg = paths.load_or_init()?;
            ensure!(
                listen.ip().is_loopback(),
                "only loopback listen addresses are allowed"
            );
            let mut lock = File::options()
                .create(true)
                .truncate(false)
                .write(true)
                .open(state)?;
            lock.try_lock()
                .context("daemon already running or lock unavailable")?;
            let listener = TcpListener::bind(listen).await?;
            let endpoint = format!("ws://{}/ws", listener.local_addr()?);
            // A paired connector waits while LocalOnly is active, so a live
            // policy change can resume it without restarting the daemon.
            let creds = if cfg.hub.enabled {
                paths.credentials()?
            } else {
                None
            };
            let node =
                NodeHandle::with_confirmation(cfg, Arc::new(Console(tokio::sync::Mutex::new(()))))?;
            lock.set_len(0)?;
            writeln!(lock, "{endpoint}")?;
            println!("negikod listening on {endpoint}");
            if let Some(creds) = creds {
                let node = node.clone();
                tokio::spawn(async move {
                    if let Err(e) = node.connect_hub(creds).await {
                        eprintln!("hub disabled: {e}");
                    }
                });
            }
            tokio::select! {result=node.serve(listener)=>result?,signal=tokio::signal::ctrl_c()=>signal?}
        }
    }
    Ok(())
}
