use anyhow::{Context, Result, ensure};
use negiko_protocol::{
    AgentDriver, McpServerDefinition, ProviderProfile, SecurityMode, SshHostProfile,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AgentConfig {
    #[serde(default)]
    pub driver: AgentDriver,
    pub label: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tui_command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tui_args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}
pub use negiko_protocol::RecipeDefinition as Recipe;

#[derive(Clone, Serialize)]
pub(crate) struct Definitions {
    pub acp_agents: BTreeMap<String, AgentConfig>,
    pub recipes: Vec<Recipe>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mcp_servers: Vec<McpServerDefinition>,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(default)]
pub struct HubConfig {
    pub enabled: bool,
    pub url: Option<String>,
}
impl Default for HubConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            url: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(default)]
pub struct NodeConfig {
    pub node_name: String,
    pub security_mode: SecurityMode,
    pub allowed_roots: Vec<PathBuf>,
    pub hub: HubConfig,
    pub acp_agents: BTreeMap<String, AgentConfig>,
    pub recipes: Vec<Recipe>,
    pub mcp_servers: Vec<McpServerDefinition>,
    pub ssh_hosts: Vec<SshHostProfile>,
    #[serde(skip)]
    pub providers: Vec<ProviderProfile>,
    /// Set only by ConfigPaths::load. Programmatic configs are memory-only.
    #[serde(skip)]
    pub paths: Option<ConfigPaths>,
}
fn clean_machine_name(raw: &str) -> Option<String> {
    let mut s = raw.trim().to_owned();
    for suffix in [".local", ".LOCAL", ".lan", ".LAN"] {
        if let Some(stripped) = s.strip_suffix(suffix) {
            s = stripped.trim().to_owned();
        }
    }
    if s.is_empty() { None } else { Some(s) }
}

/// Detect a human-friendly local computer name (works even for macOS GUI `.app` launches
/// where `HOSTNAME` is absent from the environment).
pub fn detect_machine_name() -> String {
    #[cfg(target_os = "macos")]
    {
        for (cmd, args) in [
            ("/usr/sbin/scutil", &["--get", "ComputerName"][..]),
            ("/usr/sbin/scutil", &["--get", "LocalHostName"][..]),
            ("/bin/hostname", &["-s"][..]),
        ] {
            if let Ok(out) = std::process::Command::new(cmd).args(args).output()
                && out.status.success()
                && let Ok(text) = String::from_utf8(out.stdout)
                && let Some(name) = clean_machine_name(&text)
            {
                return name;
            }
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(text) = fs::read_to_string("/etc/hostname")
            && let Some(name) = clean_machine_name(&text)
        {
            return name;
        }
        if let Ok(out) = std::process::Command::new("/bin/hostname").output()
            && out.status.success()
            && let Ok(text) = String::from_utf8(out.stdout)
            && let Some(name) = clean_machine_name(&text)
        {
            return name;
        }
    }
    #[cfg(windows)]
    {
        if let Ok(val) = std::env::var("COMPUTERNAME")
            && let Some(name) = clean_machine_name(&val)
        {
            return name;
        }
    }
    if let Ok(val) = std::env::var("HOSTNAME").or_else(|_| std::env::var("COMPUTERNAME"))
        && let Some(name) = clean_machine_name(&val)
    {
        return name;
    }
    "Negiko".into()
}

impl Default for NodeConfig {
    fn default() -> Self {
        Self {
            node_name: detect_machine_name(),
            security_mode: SecurityMode::default(),
            allowed_roots: vec![],
            hub: HubConfig::default(),
            acp_agents: presets(),
            recipes: vec![],
            mcp_servers: vec![],
            ssh_hosts: vec![],
            providers: vec![],
            paths: None,
        }
    }
}
/// GUI launchers often supply only the system PATH. Preserve its ordering and
/// any explicit overrides; do not execute user shell startup scripts.
pub fn enriched_path() -> std::ffi::OsString {
    let original = std::env::var_os("PATH");
    let mut dirs: Vec<_> = original.iter().flat_map(std::env::split_paths).collect();
    let mut append = |dir: PathBuf| {
        if dir.is_absolute()
            && !dirs.contains(&dir)
            && dir.is_dir()
            && std::env::join_paths([&dir]).is_ok()
        {
            dirs.push(dir);
        }
    };
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        for path in [
            ".local/bin",
            ".pi/agent/bin",
            ".opencode/bin",
            "Library/pnpm",
            ".local/share/pnpm",
            ".cargo/bin",
            ".bun/bin",
        ] {
            append(home.join(path));
        }
    }
    for path in ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"] {
        append(path.into());
    }
    std::env::join_paths(dirs).unwrap_or_else(|_| original.unwrap_or_default())
}

pub(crate) fn presets() -> BTreeMap<String, AgentConfig> {
    let path = enriched_path();
    let mut agents = BTreeMap::from([(
        "pi".into(),
        AgentConfig {
            label: "Pi".into(),
            driver: AgentDriver::PiRpc,
            tui_command: None,
            tui_args: vec![],
            command: "pi".into(),
            args: vec!["--mode".into(), "rpc".into()],
            env: BTreeMap::new(),
        },
    )]);
    for (id, label, cmd, package) in [
        (
            "claude",
            "Claude Code",
            "claude-agent-acp",
            Some("@agentclientprotocol/claude-agent-acp"),
        ),
        (
            "codex",
            "Codex",
            "codex-acp",
            Some("@zed-industries/codex-acp"),
        ),
        ("gemini", "Gemini CLI", "gemini", None),
        ("opencode", "OpenCode", "opencode", None),
        ("agy", "Antigravity", "agy", None),
    ] {
        let installed =
            std::env::split_paths(&path).any(|dir| dir.is_absolute() && dir.join(cmd).is_file());
        let (command, args) = match package {
            Some(pkg) if !installed => ("npx", vec!["-y".into(), pkg.into()]),
            Some(_) => (cmd, vec![]),
            None => (
                cmd,
                vec![if id == "gemini" {
                    "--acp".into()
                } else {
                    "acp".into()
                }],
            ),
        };
        agents.insert(
            id.into(),
            AgentConfig {
                driver: AgentDriver::Acp,
                tui_command: None,
                tui_args: vec![],
                label: label.into(),
                command: command.into(),
                args,
                env: BTreeMap::new(),
            },
        );
    }
    agents
}
impl NodeConfig {
    pub fn parse(text: &str) -> Result<Self> {
        let mut cfg: Self = toml::from_str(text).context("invalid node.toml")?;
        if cfg.node_name.trim().is_empty() || cfg.node_name.trim() == "Negiko" {
            cfg.node_name = detect_machine_name();
        }
        // Legacy files override a subset of presets. After the first live edit the
        // saved map is authoritative, including removal of built-in agents.
        #[derive(Deserialize)]
        struct Options {
            #[serde(default)]
            managed_agents: bool,
        }
        if !toml::from_str::<Options>(text)?.managed_agents {
            for (id, preset) in presets() {
                cfg.acp_agents.entry(id).or_insert(preset);
            }
        }
        let mut ids = HashSet::new();
        for recipe in &cfg.recipes {
            ensure!(
                !recipe.id.is_empty() && ids.insert(&recipe.id),
                "empty or duplicate recipe ID"
            );
        }
        let mut mcp_ids = HashSet::new();
        for server in &cfg.mcp_servers {
            ensure!(
                !server.id.is_empty() && mcp_ids.insert(&server.id),
                "empty or duplicate MCP server ID"
            );
        }
        let mut ssh_ids = HashSet::new();
        for host in &cfg.ssh_hosts {
            crate::ssh::validate_profile(host)?;
            ensure!(ssh_ids.insert(&host.id), "duplicate SSH host ID");
        }
        Ok(cfg)
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Credentials {
    pub node_id: String,
    pub device_token: String,
    pub bridge_ws_url: String,
}
#[derive(Deserialize, Serialize)]
struct Providers {
    providers: Vec<ProviderProfile>,
}

#[derive(Clone, Debug)]
pub struct ConfigPaths {
    pub directory: PathBuf,
    pub node_file: PathBuf,
}
impl ConfigPaths {
    pub fn resolve(path: Option<PathBuf>) -> Result<Self> {
        let path = match path {
            Some(path) => path,
            None => PathBuf::from(
                std::env::var_os("HOME")
                    .or_else(|| std::env::var_os("USERPROFILE"))
                    .context("no home directory; specify --config")?,
            )
            .join(".config/negiko"),
        };
        if path.is_file() || path.extension().is_some_and(|ext| ext == "toml") {
            let directory = path
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or(Path::new("."))
                .to_owned();
            Ok(Self {
                directory,
                node_file: path,
            })
        } else {
            Ok(Self {
                node_file: path.join("node.toml"),
                directory: path,
            })
        }
    }
    /// Bootstrap without implicitly sharing the directory from which a service
    /// manager (or a first-time status invocation) happened to launch us.
    pub fn load_or_init(&self) -> Result<NodeConfig> {
        if !self.node_file.try_exists()? {
            fs::create_dir_all(&self.directory)?;
            let mut tmp = tempfile::NamedTempFile::new_in(&self.directory)?;
            tmp.write_all(
                br#"security_mode = "prompt_high_risk"
# Add absolute workspace paths here before opening sessions.
allowed_roots = []

[hub]
enabled = true
"#,
            )?;
            tmp.as_file().sync_all()?;
            if let Err(e) = tmp.persist_noclobber(&self.node_file)
                && e.error.kind() != std::io::ErrorKind::AlreadyExists
            {
                return Err(e.error.into());
            }
        }
        self.load()
    }
    pub fn load(&self) -> Result<NodeConfig> {
        let mut config = NodeConfig::parse(
            &fs::read_to_string(&self.node_file)
                .with_context(|| format!("cannot read {}", self.node_file.display()))?,
        )?;
        let file = self.directory.join("providers.toml");
        if file.try_exists()? {
            // TOML errors can contain source lines with keys. Do not display them.
            let cfg = toml::from_str::<Providers>(&fs::read_to_string(file)?)
                .map_err(|_| anyhow::anyhow!("invalid providers.toml"))?;
            config.providers = cfg.providers;
        }
        config.paths = Some(self.clone());
        Ok(config)
    }
    pub fn credentials(&self) -> Result<Option<Credentials>> {
        let file = self.directory.join("credentials.toml");
        if !file.try_exists()? {
            return Ok(None);
        }
        Ok(Some(toml::from_str(&fs::read_to_string(file)?).map_err(
            |_| anyhow::anyhow!("invalid credentials.toml"),
        )?))
    }
    /// All in-process writers (including the desktop host) edit the latest file.
    pub fn edit_node(&self, edit: impl FnOnce(&mut toml_edit::DocumentMut)) -> Result<()> {
        static WRITER: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = WRITER.lock().unwrap();
        let mut doc = fs::read_to_string(&self.node_file)?
            .parse::<toml_edit::DocumentMut>()
            .map_err(|_| anyhow::anyhow!("invalid node.toml"))?;
        edit(&mut doc);
        let text = doc.to_string();
        NodeConfig::parse(&text).map_err(|_| anyhow::anyhow!("invalid node configuration"))?;
        let mut file = tempfile::NamedTempFile::new_in(&self.directory)?;
        file.write_all(text.as_bytes())?;
        file.as_file().sync_all()?;
        file.persist(&self.node_file)?;
        Ok(())
    }
    pub(crate) fn save_definitions(&self, next: &Definitions) -> Result<()> {
        let mut defs = toml::to_string(next)?
            .parse::<toml_edit::DocumentMut>()
            .map_err(|_| anyhow::anyhow!("invalid definitions"))?;
        self.edit_node(|doc| {
            for key in ["acp_agents", "recipes"] {
                doc[key] = std::mem::take(&mut defs[key]);
            }
            if defs.contains_key("mcp_servers") {
                doc["mcp_servers"] = std::mem::take(&mut defs["mcp_servers"]);
            } else {
                doc.remove("mcp_servers");
            }
            doc["managed_agents"] = toml_edit::value(true);
        })
    }
    pub(crate) fn save_ssh_hosts(&self, hosts: &[SshHostProfile]) -> Result<()> {
        #[derive(Serialize)]
        struct Wrapper<'a> {
            #[serde(skip_serializing_if = "slice_is_empty")]
            ssh_hosts: &'a [SshHostProfile],
        }
        fn slice_is_empty(items: &&[SshHostProfile]) -> bool {
            items.is_empty()
        }
        let mut rendered = toml::to_string(&Wrapper { ssh_hosts: hosts })?
            .parse::<toml_edit::DocumentMut>()
            .map_err(|_| anyhow::anyhow!("invalid ssh_hosts"))?;
        self.edit_node(|doc| {
            if rendered.contains_key("ssh_hosts") {
                doc["ssh_hosts"] = std::mem::take(&mut rendered["ssh_hosts"]);
            } else {
                doc.remove("ssh_hosts");
            }
        })
    }
    pub fn save_credentials(&self, creds: &Credentials) -> Result<()> {
        self.save_private("credentials.toml", creds)
    }
    pub(crate) fn save_providers(&self, profiles: &[ProviderProfile]) -> Result<()> {
        self.save_private(
            "providers.toml",
            &Providers {
                providers: profiles.to_vec(),
            },
        )
    }
    fn save_private(&self, name: &str, value: &impl Serialize) -> Result<()> {
        fs::create_dir_all(&self.directory)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.directory)?;
        file.write_all(toml::to_string(value)?.as_bytes())?;
        file.as_file().sync_all()?;
        file.persist(self.directory.join(name))?;
        Ok(())
    }
}
