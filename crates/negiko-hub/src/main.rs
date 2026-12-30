use clap::Parser;
use negiko_hub::{HubConfig, start_hub_server};
use std::{net::SocketAddr, path::PathBuf};

#[derive(Parser)]
struct Args {
    #[arg(long)]
    config: Option<PathBuf>,
    #[arg(long)]
    bind: Option<SocketAddr>,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args = Args::parse();
    let mut config = match args.config {
        Some(path) => HubConfig::from_file(path)?,
        None if std::path::Path::new("hub.toml").try_exists()? => HubConfig::from_file("hub.toml")?,
        None => HubConfig::default(),
    };
    if let Some(bind) = args.bind {
        config.bind_addr = bind;
    }
    let (addr, server) = start_hub_server(config).await?;
    eprintln!("negiko-hub listening on {addr}");
    tokio::signal::ctrl_c().await?;
    server.shutdown().await
}
