use super::{error, json};
use anyhow::ensure;
use negiko_node::{
    NodeHandle, Origin, Packet,
    config::{ConfigPaths, Credentials, NodeConfig},
};
use negiko_protocol::{ControlFrame, ControlOp, SecurityMode};
use nsh_core::prelude::*;
use std::{fs, net::TcpListener, path::PathBuf};
use tokio::{
    runtime::{Builder, Runtime},
    task::JoinHandle,
};
use toml_edit::{Array, Item, value};

// Each listener owns its tasks, including accepted sockets. Replacing roots must
// also close existing connections to the previous authorization boundary.
struct Worker(Option<Runtime>);
impl Drop for Worker {
    fn drop(&mut self) {
        if let Some(rt) = self.0.take() {
            rt.shutdown_background()
        }
    }
}

fn origin_from_ws_url(ws_url: &str) -> Option<String> {
    let trimmed = ws_url.trim();
    let (scheme, rest) = if let Some(r) = trimmed.strip_prefix("wss://") {
        ("https", r)
    } else if let Some(r) = trimmed.strip_prefix("ws://") {
        ("http", r)
    } else if let Some(r) = trimmed.strip_prefix("https://") {
        ("https", r)
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        ("http", r)
    } else {
        return None;
    };
    let authority = rest.split('/').next()?.trim();
    if authority.is_empty() {
        return None;
    }
    Some(format!("{scheme}://{authority}"))
}

#[class]
/// Native-only Node and scoped loopback server. Dispose to stop all connections.
pub struct EmbeddedNode {
    paths: ConfigPaths,
    node: NodeHandle,
    worker: Worker,
    endpoint: String,
    enabled: bool,
    paired: Option<String>,
    paired_origin: Option<String>,
    tunnel: Option<JoinHandle<()>>,
    pairing: bool,
    // Keep isolated profiles alive across listener replacement.
    temporary: Option<tempfile::TempDir>,
}
impl EmbeddedNode {
    fn prepare(paths: ConfigPaths, cfg: NodeConfig) -> anyhow::Result<Self> {
        let worker = Worker(Some(
            Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()?,
        ));
        let enabled = cfg.hub.enabled;
        let rt = worker.0.as_ref().unwrap();
        let (node, endpoint) = {
            let _enter = rt.enter();
            let node = NodeHandle::new(cfg)?;
            let socket = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
            socket.set_nonblocking(true)?;
            let endpoint = format!("ws://{}/ws", socket.local_addr()?);
            let listener = tokio::net::TcpListener::from_std(socket)?;
            let serving = node.clone();
            rt.spawn(async move {
                if let Err(e) = serving.serve(listener).await {
                    eprintln!("loopback: {e}")
                }
            });
            (node, endpoint)
        };
        Ok(Self {
            paths,
            node,
            worker,
            endpoint,
            enabled,
            paired: None,
            paired_origin: None,
            tunnel: None,
            pairing: false,
            temporary: None,
        })
    }
    fn runtime(&self) -> &Runtime {
        self.worker.0.as_ref().unwrap()
    }
    fn connect(&mut self, creds: Option<Credentials>) {
        if let Some(task) = self.tunnel.take() {
            task.abort()
        }
        self.paired = creds.as_ref().map(|c| c.node_id.clone());
        self.paired_origin = creds
            .as_ref()
            .and_then(|c| origin_from_ws_url(&c.bridge_ws_url));
        if self.enabled
            && let Some(creds) = creds
        {
            let node = self.node.clone();
            self.tunnel = Some(self.runtime().spawn(async move {
                if let Err(e) = node.connect_hub(creds).await {
                    eprintln!("tunnel: {e}")
                }
            }));
        }
    }
    fn start(path: Option<String>) -> anyhow::Result<Self> {
        let temporary = (path.as_deref() == Some(":temporary:"))
            .then(tempfile::tempdir)
            .transpose()?;
        let default_desktop_profile = temporary.is_none()
            && path.is_none()
            && std::env::var_os("NEGIKO_CONFIG_DIR").is_none();
        let paths = ConfigPaths::resolve(match &temporary {
            Some(dir) => Some(dir.path().join("config")),
            None => path
                .map(PathBuf::from)
                .or_else(|| std::env::var_os("NEGIKO_CONFIG_DIR").map(PathBuf::from)),
        })?;
        let mut cfg = paths.load_or_init()?;
        let creds = paths.credentials()?;
        if let Some(dir) = &temporary {
            let work = dir.path().join("workspace");
            fs::create_dir(&work)?;
            cfg.allowed_roots = vec![work];
        } else if default_desktop_profile && creds.is_none() {
            let bot_workspaces = paths
                .directory
                .canonicalize()
                .unwrap_or_else(|_| paths.directory.clone())
                .join("workspaces");
            let only_internal_bot_root = cfg.allowed_roots.is_empty()
                || cfg.allowed_roots.iter().all(|root| {
                    root.canonicalize().unwrap_or_else(|_| root.clone()) == bot_workspaces
                });
            if only_internal_bot_root
                && let Some(home) = std::env::var_os("HOME")
                    .or_else(|| std::env::var_os("USERPROFILE"))
                    .map(PathBuf::from)
                    .and_then(|p| p.canonicalize().ok())
                && home.is_dir()
                && !cfg.allowed_roots.contains(&home)
            {
                cfg.allowed_roots.insert(0, home);
                let persisted: Array = cfg
                    .allowed_roots
                    .iter()
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                let _ = Self::persist(&paths, "allowed_roots", value(persisted));
            }
        }
        let mut host = Self::prepare(paths, cfg)?;
        host.temporary = temporary;
        host.connect(creds);
        Ok(host)
    }
    fn persist(paths: &ConfigPaths, key: &str, item: Item) -> anyhow::Result<()> {
        paths.edit_node(|doc| doc[key] = item)
    }
    fn replace_roots(&mut self, roots: Vec<String>) -> anyhow::Result<()> {
        ensure!(!self.pairing, "pairing in progress");
        let mut cfg = self.paths.load()?;
        cfg.security_mode = self.node.security_mode();
        cfg.allowed_roots = roots.iter().map(PathBuf::from).collect();
        ensure!(
            cfg.allowed_roots.iter().all(|p| p.is_absolute()),
            "use absolute directories"
        );
        let creds = self.paths.credentials()?;
        let mut next = Self::prepare(self.paths.clone(), cfg)?;
        Self::persist(
            &self.paths,
            "allowed_roots",
            value(roots.into_iter().collect::<Array>()),
        )?;
        next.connect(creds);
        next.temporary = self.temporary.take();
        *self = next;
        Ok(())
    }
}

const DEFAULT_SOUL_MD: &str = "\
# SOUL.md — Assistant Persona & Boundaries

## Identity
- Role: Resident AI Companion & Engineering Partner
- Tone: Clear, warm, proactive, and concise

## Core Principles
- Remember the user's preferences, habits, and long-term goals across sessions.
- Ask clarifying questions when intent is ambiguous; take decisive action when clear.
- Keep responses well-structured, honest, and free of filler.
";

const DEFAULT_USER_MD: &str = "\
# USER.md — Owner Profile

- Preferred Name:
- Primary Languages & Stack:
- Communication Style:
- Current Goals & Focus Areas:
";

const DEFAULT_MEMORY_MD: &str = "\
# MEMORY.md — Curated Long-Term Notes

<!-- High-signal facts, recurring workflows, and stable preferences curated over time. -->
";

pub(crate) fn seed_bot_soul_files(root: &std::path::Path) -> std::io::Result<()> {
    for (name, content) in [
        ("SOUL.md", DEFAULT_SOUL_MD),
        ("USER.md", DEFAULT_USER_MD),
        ("MEMORY.md", DEFAULT_MEMORY_MD),
    ] {
        let target = root.join(name);
        if !target.try_exists()? {
            fs::write(&target, content)?;
        }
    }
    Ok(())
}

#[class]
impl EmbeddedNode {
    /// Load a config directory, NEGIKO_CONFIG_DIR or the standard Negiko path.
    /// :temporary: creates a disposable profile with its own empty workspace.
    pub fn new(config_dir: Option<String>) -> Result<Self, String> {
        Self::start(config_dir).map_err(error)
    }
    #[getter]
    /// Loopback WebSocket endpoint. Changes after replacing roots.
    pub fn url(&self) -> String {
        self.endpoint.clone()
    }
    /// Read public local summary, Hub switch and pairing ID as JSON.
    pub fn info(&self) -> Result<String, String> {
        json(
            &serde_json::json!({
                "node": self.node.summary("local".into()),
                "paired_id": self.paired,
                "paired_origin": self.paired_origin,
                "hub_enabled": self.enabled
            }),
        )
    }
    /// Read public local provider descriptors only.
    pub fn public_providers(&self) -> Result<String, String> {
        json(&self.node.public_providers())
    }
    /// Save a private local profile and return only its public descriptor.
    pub fn upsert_local_provider(&self, profile: String) -> Result<String, String> {
        let value: serde_json::Value =
            serde_json::from_str(&profile).map_err(|_| "invalid provider profile")?;
        let replace_headers = value.get("extra_headers").is_some();
        let profile = serde_json::from_value(value).map_err(|_| "invalid provider profile")?;
        json(
            &self
                .node
                .save_local_provider(profile, replace_headers)
                .map_err(error)?,
        )
    }
    /// Editing metadata only; never expose the credential or private headers.
    pub fn provider_endpoint(&self, id: String) -> Result<String, String> {
        json(&self.node.provider_endpoint(&id).map_err(error)?)
    }
    /// Pick the directory itself, even if empty. NSH pickFolder returns only relative file names.
    pub async fn choose_directory(this: Instance<Self>) -> Result<String, String> {
        let task = this.with(|host| {
            host.runtime().spawn(async move {
                let (app, args): (&str, &[&str]) = if cfg!(target_os = "macos") {
                    (
                        "/usr/bin/osascript",
                        &["-e", "POSIX path of (choose folder)"],
                    )
                } else if cfg!(windows) {
                    let script = "Add-Type -AssemblyName System.Windows.Forms; \
                    $d=New-Object System.Windows.Forms.FolderBrowserDialog; \
                    if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath }";
                    (
                        "powershell.exe",
                        &["-NoProfile", "-STA", "-Command", script],
                    )
                } else {
                    ("zenity", &["--file-selection", "--directory"])
                };
                tokio::process::Command::new(app).args(args).output().await
            })
        });
        let out = task.await.map_err(error)?.map_err(error)?;
        if !out.status.success() || out.stdout.is_empty() {
            return Ok(String::new());
        }
        let path = PathBuf::from(
            String::from_utf8(out.stdout)
                .map_err(error)?
                .trim_end_matches(['\r', '\n']),
        );
        Ok(path
            .canonicalize()
            .map_err(error)?
            .to_string_lossy()
            .into_owned())
    }
    /// Probe a local profile without writing credentials or returning them to JS.
    pub async fn probe_provider(
        this: Instance<Self>,
        profile_json: String,
    ) -> Result<String, String> {
        let input = serde_json::from_str(&profile_json).map_err(|_| "invalid provider profile")?;
        let task = this.with(|host| {
            let node = host.node.clone();
            host.runtime()
                .spawn(async move { node.probe_provider(input).await })
        });
        json(&task.await.map_err(error)?.map_err(error)?)
    }
    /// Remove a local provider by ID.
    pub fn remove_local_provider(&self, id: String) -> Result<bool, String> {
        self.node.remove_local_provider(&id).map_err(error)
    }
    /// Provision a private folder without granting access to credentials or other config files.
    pub fn ensure_bot_workspace(&mut self, slug: String) -> Result<String, String> {
        if slug.is_empty()
            || slug.len() > 96
            || !slug
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err("Invalid workspace slug".into());
        }
        let mut root = self.paths.directory.canonicalize().map_err(error)?;
        for part in ["workspaces", &slug] {
            root.push(part);
            if let Err(e) = fs::create_dir(&root)
                && e.kind() != std::io::ErrorKind::AlreadyExists
            {
                return Err(error(e));
            }
            if !fs::symlink_metadata(&root).map_err(error)?.is_dir() {
                return Err("Workspace is not a directory".into());
            }
        }
        seed_bot_soul_files(&root).map_err(error)?;
        let parent = root
            .parent()
            .ok_or("Invalid workspace")?
            .to_string_lossy()
            .into_owned();
        let mut roots = self.node.summary("local".into()).allowed_roots;
        if !roots.contains(&parent) {
            roots.push(parent);
            self.replace_roots(roots).map_err(error)?;
        }
        Ok(root.to_string_lossy().into_owned())
    }
    /// Validate and persist absolute directories and restart the listener.
    pub fn set_allowed_roots(&mut self, roots: Vec<String>) -> Result<(), String> {
        self.replace_roots(roots).map_err(error)
    }
    /// Change remote access locally, including immediate tunnel cutoff.
    pub async fn set_security_mode(this: Instance<Self>, mode: String) -> Result<(), String> {
        let security_mode: SecurityMode =
            serde_json::from_value(mode.clone().into()).map_err(error)?;
        this.with(|host| {
            let node = host.node.clone();
            let paths = host.paths.clone();
            // Never delay a local cutoff on disk I/O; fail closed when granting access.
            let saved = if security_mode == SecurityMode::LocalOnly {
                Ok(())
            } else {
                Self::persist(&host.paths, "security_mode", value(&mode))
            };
            saved.map_err(error)?;
            Ok::<_, String>(host.runtime().spawn(async move {
                let reply = node
                    .request(
                        Origin::Local,
                        ControlFrame {
                            id: "policy".into(),
                            target_node_id: None,
                            payload: ControlOp::NodePolicy { security_mode },
                        },
                    )
                    .await;
                ensure!(
                    matches!(reply,Packet::Control(f) if f.payload==ControlOp::Ack),
                    "policy refused"
                );
                if security_mode == SecurityMode::LocalOnly {
                    Self::persist(&paths, "security_mode", value("local_only"))?;
                }
                Ok::<_, anyhow::Error>(())
            }))
        })?
        .await
        .map_err(error)?
        .map_err(error)
    }
    /// Claim a Hub pairing code and begin the reverse connection.
    pub async fn pair(this: Instance<Self>, url: String, code: String) -> Result<(), String> {
        let task = this.with_mut(|host| {
            if !host.enabled || host.pairing || host.paired.is_some() {
                return Err("enable Hub and disconnect existing pairing first");
            }
            host.pairing = true;
            let paths = host.paths.clone();
            let name = host.node.summary("local".into()).display_name;
            Ok(host.runtime().spawn(async move {
                paths
                    .claim_pairing_code(&url, &code, &name, std::env::consts::OS)
                    .await
            }))
        })?;
        let result = task.await;
        if this.is_disposed() {
            return Err("node closed".into());
        }
        this.with_mut(|host| {
            host.pairing = false;
            host.connect(Some(result.map_err(error)?.map_err(error)?));
            Ok(())
        })
    }
    /// Stop the reverse connection and forget its local credentials.
    pub fn unpair(&mut self) -> Result<(), String> {
        if self.pairing {
            return Err("pairing in progress".into());
        }
        self.connect(None);
        let file = self.paths.directory.join("credentials.toml");
        if file.try_exists().map_err(error)? {
            fs::remove_file(file).map_err(error)?;
        }
        Ok(())
    }
}
