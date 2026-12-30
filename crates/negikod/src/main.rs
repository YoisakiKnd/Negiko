#![forbid(unsafe_code)]
use clap::{Parser, Subcommand};
use std::{net::SocketAddr, path::PathBuf};

#[derive(Parser)]
struct Cli {
    /// Configuration directory or node.toml path.
    #[arg(long, global = true)]
    config: Option<PathBuf>,
    #[command(subcommand)]
    command: Action,
}

#[derive(Subcommand)]
enum Action {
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
    let cli = Cli::parse();
    let paths = ConfigPaths::resolve(cli.config)?;
    let cfg = paths.load_or_init()?;
    let state = paths.directory.join("negikod.lock");
    match cli.command {
        Action::Pair { code, hub } => {
            let creds = paths
                .claim_pairing_code(&hub, &code, &cfg.node_name, std::env::consts::OS)
                .await?;
            println!("Paired node {}", creds.node_id);
        }
        Action::Status => {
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
