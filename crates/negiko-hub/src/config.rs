use crate::providers::ProviderInput;
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct HubConfig {
    #[serde(default = "default_true")]
    pub enable_cloud_workspace: bool,
    #[serde(default)]
    pub cloud_workspaces_dir: Option<PathBuf>,
    pub bind_addr: SocketAddr,
    pub database_url: String,
    pub static_dir: Option<PathBuf>,
    /// External HTTP(S) origin when TLS terminates at a reverse proxy.
    pub public_url: Option<String>,
    pub shared_providers: Vec<SharedProvider>,
    /// Embedders only. Never read from TOML or synthesized on startup.
    #[serde(skip)]
    pub dev_master_key: Option<[u8; 32]>,
}

fn default_true() -> bool {
    true
}

impl Default for HubConfig {
    fn default() -> Self {
        Self {
            enable_cloud_workspace: true,
            cloud_workspaces_dir: None,
            bind_addr: ([127, 0, 0, 1], 8787).into(),
            database_url: "sqlite://./negiko_hub.db?mode=rwc".into(),
            static_dir: None,
            public_url: None,
            shared_providers: vec![],
            dev_master_key: None,
        }
    }
}

#[derive(Deserialize)]
pub struct SharedProvider {
    pub api_key_env: Option<String>,
    #[serde(flatten)]
    pub provider: ProviderInput,
}

impl HubConfig {
    pub fn from_file(path: impl AsRef<Path>) -> Result<Self> {
        let contents = std::fs::read_to_string(path)?;
        // A TOML diagnostic may include the complete API key line.
        toml::from_str(&contents)
            .map_err(|e| anyhow::anyhow!("invalid hub configuration: {}", e.message()))
    }

    pub(crate) fn bridge_url(&self) -> Result<Option<String>> {
        let Some(origin) = &self.public_url else {
            return Ok(None);
        };
        let mut url = reqwest::Url::parse(origin).context("invalid public_url")?;
        ensure!(
            url.has_host() && url.username().is_empty() && url.password().is_none(),
            "invalid public_url host"
        );
        let scheme = match url.scheme() {
            "https" | "wss" => "wss",
            "http" | "ws" => "ws",
            _ => anyhow::bail!("invalid public_url scheme"),
        };
        url.set_scheme(scheme)
            .map_err(|_| anyhow::anyhow!("invalid public_url"))?;
        Ok(Some(url.join("/api/v1/bridge")?.into()))
    }
}
