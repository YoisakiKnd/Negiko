#![forbid(unsafe_code)]
use anyhow::{Context, Result};
use clap::Parser;
use negiko_hub::{HubConfig, start_hub_server};
use rand::{RngCore, rngs::OsRng};
use std::{
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    net::SocketAddr,
    path::{Path, PathBuf},
};

#[derive(Parser)]
#[command(version)]
struct Args {
    /// Use this TOML file instead of looking for ./hub.toml.
    #[arg(long, value_name = "FILE")]
    config: Option<PathBuf>,
    #[arg(long, value_name = "SOCKET_ADDR")]
    bind: Option<SocketAddr>,
    /// Master key and default database/workspace location.
    #[arg(long, value_name = "DIR", default_value = "./negiko-hub-data")]
    data_dir: PathBuf,
    /// Web bundle (otherwise look for web/ in the working or executable directory).
    #[arg(long, value_name = "DIR")]
    static_dir: Option<PathBuf>,
    /// External origin for pairing behind a reverse proxy.
    #[arg(long, value_name = "URL")]
    public_url: Option<String>,
}

fn master_key(dir: &Path) -> Result<[u8; 32]> {
    let path = dir.join("hub.master.key");
    let read = || -> Result<_> {
        let mut key = [0; 32];
        hex::decode_to_slice(fs::read_to_string(&path)?.trim(), &mut key)
            .context("hub.master.key must contain 32 hex-encoded bytes")?;
        Ok(key)
    };
    if path.try_exists()? {
        return read();
    }
    // Publish only a complete key. If two processes race, both use the winner.
    let mut file = tempfile::Builder::new().make_in(dir, |name| {
        let mut options = OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options.write(true).create_new(true).open(name)
    })?;
    let mut key = [0; 32];
    OsRng.try_fill_bytes(&mut key)?;
    file.write_all(hex::encode(key).as_bytes())?;
    file.as_file().sync_all()?;
    match file.persist_noclobber(&path) {
        Ok(_) => Ok(key),
        Err(e) if e.error.kind() == ErrorKind::AlreadyExists => read(),
        Err(e) => Err(e.error.into()),
    }
}

fn web_bundle() -> Option<PathBuf> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_owned));
    [std::env::current_dir().ok(), exe_dir]
        .into_iter()
        .flatten()
        .map(|dir| dir.join("web"))
        .find(|dir| dir.join("index.html").is_file())
}

#[tokio::main]
async fn main() -> Result<()> {
    let args = Args::parse();
    let path = args.config.as_deref().unwrap_or(Path::new("hub.toml"));
    let settings = if args.config.is_some() || path.try_exists()? {
        fs::read_to_string(path)?
            .parse::<toml::Table>()
            .map_err(|e| anyhow::anyhow!("invalid hub configuration: {}", e.message()))?
    } else {
        toml::Table::new()
    };
    let explicit_database = settings.contains_key("database_url");
    let mut config: HubConfig = settings.try_into().map_err(|e: toml::de::Error| {
        anyhow::anyhow!("invalid hub configuration: {}", e.message())
    })?;
    let mut dirs = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        dirs.mode(0o700);
    }
    dirs.recursive(true).create(&args.data_dir)?;
    let data = args.data_dir.canonicalize()?;
    if !explicit_database {
        let db = reqwest::Url::from_file_path(data.join("negiko_hub.db"))
            .map_err(|_| anyhow::anyhow!("invalid database path"))?;
        config.database_url = format!("sqlite://{}?mode=rwc", db.path());
    }
    config
        .cloud_workspaces_dir
        .get_or_insert_with(|| data.join("workspaces"));
    if let Some(bind) = args.bind {
        config.bind_addr = bind;
    }
    config.public_url = args.public_url.or(config.public_url);
    config.static_dir = args.static_dir.or(config.static_dir).or_else(web_bundle);
    if let Some(web) = &config.static_dir {
        anyhow::ensure!(
            web.join("index.html").is_file(),
            "Web UI is missing index.html: {}",
            web.display()
        );
        anyhow::ensure!(
            !data.starts_with(web.canonicalize()?),
            "data directory must not be served as Web UI assets"
        );
    }
    if std::env::var_os("NEGIKO_MASTER_KEY").is_none() {
        config.dev_master_key = Some(master_key(&data).context("loading Hub master key")?);
    }
    let web = config.static_dir.clone();
    let cloud = config.enable_cloud_workspace;
    let (addr, server) = start_hub_server(config).await?;
    eprintln!(
        "negiko-hub {} listening on {addr}",
        env!("CARGO_PKG_VERSION")
    );
    eprintln!(
        "  Web UI: {}",
        web.as_deref()
            .map_or_else(|| "disabled".into(), |dir| dir.display().to_string())
    );
    eprintln!(
        "  Cloud Server workspaces: {}",
        if cloud { "enabled" } else { "disabled" }
    );
    eprintln!("  Data directory: {}", data.display());
    tokio::signal::ctrl_c().await?;
    server.shutdown().await
}

#[test]
fn provisioning_is_persistent_and_never_replaces_an_existing_key() -> Result<()> {
    let data = tempfile::tempdir()?;
    let dir = data.path();
    let path = dir.join("hub.master.key");
    let key = std::thread::scope(|scope| -> Result<_> {
        let other = scope.spawn(|| master_key(dir));
        let key = master_key(dir)?;
        assert_eq!(other.join().unwrap()?, key);
        Ok(key)
    })?;
    assert_eq!(fs::read_to_string(&path)?, hex::encode(key));
    assert_eq!(master_key(dir)?, key);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(path.metadata()?.permissions().mode() & 0o777, 0o600);
    }
    fs::write(&path, "bad key")?;
    assert!(master_key(dir).is_err());
    assert_eq!(fs::read_to_string(path)?, "bad key");
    Ok(())
}
