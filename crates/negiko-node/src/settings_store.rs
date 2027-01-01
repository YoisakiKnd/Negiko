use crate::{
    NodeHandle, Op, config::NodeConfig, cron_scheduler::Scheduler, secrets_vault::SecretsVault,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().context("missing directory")?)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

pub(crate) fn save(path: &Path, value: &impl Serialize) -> Result<()> {
    atomic_write(path, &serde_json::to_vec_pretty(value)?)
}

pub(crate) fn load<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn defaults() -> Value {
    json!({
        "general": {"keep_awake": false, "language": "system", "launch_at_login": false},
        "chat": {"send_with_enter": true, "show_thinking": true},
        "appearance": {"theme": "system", "font_size": 14},
        "keybindings": {"new_chat": "Mod+N", "search": "Mod+K"},
        "toksave": {"enabled": true, "lazy_tools": true},
        "web_search": {"engine": "duckduckgo", "endpoint": null, "secret_name": null},
        "network": {"proxy": null, "timeout_seconds": 30},
        "terminal": {"shell_integration": true},
        "recipe_env": {}
    })
}

fn merge(target: &mut Value, patch: Value) {
    if let Value::Object(map) = patch {
        if !target.is_object() {
            *target = json!({});
        }
        for (k, v) in map {
            merge(&mut target[k], v);
        }
    } else {
        *target = patch;
    }
}

struct KeepAwake {
    #[cfg(target_os = "macos")]
    child: std::process::Child,
}
impl KeepAwake {
    fn start() -> Result<Self> {
        Ok(Self {
            #[cfg(target_os = "macos")]
            child: std::process::Command::new("/usr/bin/caffeinate")
                .args(["-i", "-w", &std::process::id().to_string()])
                .spawn()?,
        })
    }
}
#[cfg(target_os = "macos")]
impl Drop for KeepAwake {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Settings {
    tree: Value,
    awake: Option<KeepAwake>,
}

pub(crate) struct Intelligence {
    pub dir: PathBuf,
    pub shell: crate::shell_inject::Integration,
    settings: Mutex<Settings>,
    pub skills_lock: Mutex<()>,
    pub db: Mutex<Option<rusqlite::Connection>>,
    pub vault: SecretsVault,
    pub cron: Scheduler,
    // Programmatic nodes with no config must not share a database or vault.
    _temp: Option<tempfile::TempDir>,
}
impl Intelligence {
    pub fn new(config: &NodeConfig) -> Result<Self> {
        let temp = config.paths.is_none().then(tempfile::tempdir).transpose()?;
        let dir = match &config.paths {
            Some(paths) => paths.directory.clone(),
            None => temp.as_ref().unwrap().path().to_owned(),
        };
        fs::create_dir_all(&dir)?;
        let mut tree = defaults();
        if let Some(patch) = load::<Value>(&dir.join("settings.json"))? {
            ensure!(patch.is_object(), "invalid settings");
            merge(&mut tree, patch);
        }
        let awake = (tree["general"]["keep_awake"] == true)
            .then(KeepAwake::start)
            .transpose()?;
        Ok(Self {
            shell: crate::shell_inject::Integration::new(
                dir.join("shell"),
                tree["terminal"]["shell_integration"]
                    .as_bool()
                    .unwrap_or(true),
            ),
            settings: Mutex::new(Settings { tree, awake }),
            skills_lock: Mutex::default(),
            db: Mutex::default(),
            vault: SecretsVault::new(&dir),
            cron: Scheduler::default(),
            dir,
            _temp: temp,
        })
    }
    pub fn section(&self, key: &str) -> Value {
        self.settings.lock().unwrap().tree[key].clone()
    }
    fn settings(&self, patch: Option<Value>) -> Result<Op> {
        let mut state = self.settings.lock().unwrap();
        if let Some(patch) = patch {
            ensure!(patch.is_object(), "settings patch must be an object");
            let mut tree = state.tree.clone();
            merge(&mut tree, patch);
            for key in defaults().as_object().unwrap().keys() {
                ensure!(tree[key].is_object(), "invalid settings section {key}");
            }
            let enabled = tree["general"]["keep_awake"]
                .as_bool()
                .context("keep_awake must be boolean")?;
            let integration = tree["terminal"]["shell_integration"]
                .as_bool()
                .context("shell_integration must be boolean")?;
            let search = &tree["web_search"];
            ensure!(
                matches!(
                    search["engine"].as_str(),
                    Some("duckduckgo" | "brave" | "searxng" | "tavily")
                ),
                "unknown web search engine"
            );
            ensure!(
                search["api_key"].is_null()
                    || search["api_key"]
                        .as_str()
                        .is_some_and(crate::secrets_vault::is_placeholder),
                "use a vault reference for the web search key"
            );
            let guard = (enabled && state.awake.is_none())
                .then(KeepAwake::start)
                .transpose()?;
            save(&self.dir.join("settings.json"), &tree)?;
            self.shell.set_enabled(integration);
            state.tree = tree;
            if !enabled || guard.is_some() {
                state.awake = guard;
            }
        }
        Ok(Op::SettingsState {
            settings: state.tree.clone(),
        })
    }
}

impl NodeHandle {
    // File I/O, SQLite queries and transcript scans stay off the socket/runtime threads.
    pub(crate) async fn intelligence_request(&self, op: Op) -> Result<Op> {
        let node = self.clone();
        tokio::task::spawn_blocking(move || {
            let store = &node.0.intel;
            match op {
                Op::SettingsGet => store.settings(None),
                Op::SettingsPatch { patch } => store.settings(Some(patch)),
                Op::SecretsList | Op::SecretsSet { .. } | Op::SecretsDelete { .. } => {
                    let changed = !matches!(op, Op::SecretsList);
                    let reply = store.vault.dispatch(op)?;
                    if changed {
                        node.0.mcp.clear();
                    }
                    Ok(reply)
                }
                Op::SkillsList { .. }
                | Op::SkillsRead { .. }
                | Op::SkillsUpsert { .. }
                | Op::SkillsToggle { .. }
                | Op::SkillsDelete { .. }
                | Op::PromptsList
                | Op::PromptsUpsert { .. }
                | Op::PromptsDelete { .. } => node.skills(op),
                Op::MemoryList { .. }
                | Op::MemoryUpsert { .. }
                | Op::MemoryDelete { .. }
                | Op::MemoryClear
                | Op::BotMemoryToolCall { .. }
                | Op::SearchGlobal { .. } => node.memory(op),
                _ => bail!("not an intelligence request"),
            }
        })
        .await?
    }
}
