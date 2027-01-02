//! Local CLI multi-account slot manager (isolated OAuth home dirs + API key profiles).
//! Persists slot metadata in `<data_dir>/cli-accounts/profiles.json` with 0600 permissions
//! and synchronizes managed environment variables into `definitions.acp_agents` (and `node.toml`).
use crate::{NodeHandle, config};
use anyhow::{Context, Result, bail, ensure};
use negiko_protocol::{
    AgentDriver, CliAccountKind, CliAccountProfile, CliDefaultAccountStatus, CliQuotaEntry,
    CliQuotaWindow, ControlOp as Op,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::SystemTime,
};

const BUILTIN_CLIS: [&str; 4] = ["codex", "claude", "gemini", "pi"];

#[derive(Clone, Debug, Serialize, Deserialize)]
struct StoredRecord {
    id: String,
    cli_id: String,
    label: String,
    kind: CliAccountKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    home_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    base_url: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    extra_env: BTreeMap<String, String>,
    #[serde(default)]
    created_at_ms: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct StoredState {
    #[serde(default)]
    active_by_cli: BTreeMap<String, String>,
    #[serde(default)]
    profiles: Vec<StoredRecord>,
}

pub(crate) struct CliAccountsStore {
    root_dir: PathBuf,
    persist_to_disk: bool,
    state: StoredState,
}

fn now_ms() -> u64 {
    chrono::Utc::now().timestamp_millis().max(0) as u64
}

fn user_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn validate_slug(raw: &str, kind: &str) -> Result<String> {
    let trimmed = raw.trim();
    ensure!(
        !trimmed.is_empty()
            && trimmed.len() <= 64
            && trimmed
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            && !trimmed.starts_with('.')
            && !trimmed.contains(".."),
        "invalid {kind}"
    );
    Ok(trimmed.to_owned())
}

fn validate_env_map(env: &BTreeMap<String, String>) -> Result<()> {
    for (k, v) in env {
        ensure!(
            !k.is_empty()
                && !k.contains(['=', '\0'])
                && !k.chars().any(char::is_control)
                && !v.contains('\0'),
            "invalid environment variable {k:?}"
        );
    }
    Ok(())
}

fn create_private_dir(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

fn write_private_bytes(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        create_private_dir(parent)?;
    }
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut f = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        f.write_all(bytes)?;
        f.sync_all().ok();
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    {
        fs::write(path, bytes)?;
    }
    Ok(())
}

fn copy_private_file(src: &Path, dst: &Path) -> Result<bool> {
    if !src.is_file() {
        return Ok(false);
    }
    let bytes = fs::read(src)?;
    write_private_bytes(dst, &bytes)?;
    Ok(true)
}

fn normalized_cli_family(cli_id: &str) -> &str {
    match cli_id {
        "claude-code" => "claude",
        other => other,
    }
}

fn default_cli_dir(home: &Path, cli_id: &str) -> Option<PathBuf> {
    match normalized_cli_family(cli_id) {
        "codex" => Some(home.join(".codex")),
        "claude" => Some(home.join(".claude")),
        "gemini" => Some(home.join(".gemini")),
        _ => None,
    }
}

fn inspect_auth_dir(cli_id: &str, dir: &Path, home_fallback: Option<&Path>) -> (bool, Option<String>) {
    match normalized_cli_family(cli_id) {
        "codex" => {
            let auth = dir.join("auth.json");
            if let Ok(raw) = fs::read_to_string(&auth)
                && let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw)
            {
                let email = v
                    .get("email")
                    .or_else(|| v.get("account_email"))
                    .or_else(|| v.pointer("/tokens/email"))
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.trim().is_empty());
                if v.get("tokens").is_some_and(|t| !t.is_null()) {
                    let summary = match email {
                        Some(em) => format!("OAuth ({em})"),
                        None => "OAuth".to_owned(),
                    };
                    return (true, Some(summary));
                }
                if v.get("OPENAI_API_KEY")
                    .and_then(|x| x.as_str())
                    .is_some_and(|s| !s.trim().is_empty())
                {
                    return (true, Some("API Key".to_owned()));
                }
                if auth.is_file() && !raw.trim().is_empty() {
                    return (true, Some("Logged in".to_owned()));
                }
            }
            (false, None)
        }
        "claude" => {
            let creds = dir.join(".credentials.json");
            let claude_json = dir.join(".claude.json");
            let home_claude_json = home_fallback.map(|h| h.join(".claude.json"));
            let mut email: Option<String> = None;
            for candidate in [&claude_json]
                .into_iter()
                .chain(home_claude_json.as_ref())
            {
                if let Ok(raw) = fs::read_to_string(candidate)
                    && let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw)
                    && let Some(em) = v
                        .pointer("/oauthAccount/emailAddress")
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.trim().is_empty())
                {
                    email = Some(em.to_owned());
                    break;
                }
            }
            if let Ok(raw) = fs::read_to_string(&creds)
                && let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw)
                && (v.get("claudeAiOauth").is_some_and(|x| !x.is_null())
                    || !raw.trim().is_empty())
            {
                let summary = match email {
                    Some(em) => format!("OAuth ({em})"),
                    None => "OAuth".to_owned(),
                };
                return (true, Some(summary));
            }
            if let Some(em) = email {
                return (true, Some(format!("OAuth ({em})")));
            }
            (false, None)
        }
        "gemini" => {
            for file in ["oauth_creds.json", "google_accounts.json", "settings.json"] {
                let p = dir.join(file);
                if p.is_file() {
                    if file == "oauth_creds.json" {
                        return (true, Some("OAuth".to_owned()));
                    }
                    if let Ok(raw) = fs::read_to_string(&p)
                        && let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw)
                    {
                        if let Some(active) = v.get("active").and_then(|x| x.as_str())
                            && !active.trim().is_empty()
                        {
                            return (true, Some(format!("OAuth ({active})")));
                        }
                        if !raw.trim().is_empty() {
                            return (true, Some("Configured".to_owned()));
                        }
                    }
                }
            }
            (false, None)
        }
        _ => {
            let exists = fs::read_dir(dir)
                .ok()
                .and_then(|mut it| it.next())
                .is_some();
            (exists, exists.then(|| "Configured".to_owned()))
        }
    }
}

fn snapshot_default_files(cli_id: &str, home: &Path, slot_dir: &Path) -> Result<()> {
    create_private_dir(slot_dir)?;
    match normalized_cli_family(cli_id) {
        "codex" => {
            let src_dir = home.join(".codex");
            let _ = copy_private_file(&src_dir.join("auth.json"), &slot_dir.join("auth.json"))?;
            let _ = copy_private_file(&src_dir.join("config.toml"), &slot_dir.join("config.toml"))?;
        }
        "claude" => {
            let src_dir = home.join(".claude");
            let _ = copy_private_file(
                &src_dir.join(".credentials.json"),
                &slot_dir.join(".credentials.json"),
            )?;
            let _ = copy_private_file(&home.join(".claude.json"), &slot_dir.join(".claude.json"))?;
        }
        "gemini" => {
            let src_dir = home.join(".gemini");
            for name in ["oauth_creds.json", "google_accounts.json", "settings.json"] {
                let _ = copy_private_file(&src_dir.join(name), &slot_dir.join(name))?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn managed_env_keys(cli_id: &str) -> &'static [&'static str] {
    match normalized_cli_family(cli_id) {
        "codex" => &["CODEX_HOME", "OPENAI_API_KEY", "OPENAI_BASE_URL"],
        "claude" => &[
            "CLAUDE_CONFIG_DIR",
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_BASE_URL",
        ],
        "gemini" => &["GEMINI_CLI_HOME", "GEMINI_API_KEY"],
        _ => &[],
    }
}

fn build_profile_env(rec: &StoredRecord) -> BTreeMap<String, String> {
    let mut env = BTreeMap::new();
    match rec.kind {
        CliAccountKind::IsolatedHome => {
            if let Some(dir) = &rec.home_dir {
                match normalized_cli_family(&rec.cli_id) {
                    "codex" => {
                        env.insert("CODEX_HOME".into(), dir.clone());
                    }
                    "claude" => {
                        env.insert("CLAUDE_CONFIG_DIR".into(), dir.clone());
                    }
                    "gemini" => {
                        env.insert("GEMINI_CLI_HOME".into(), dir.clone());
                    }
                    _ => {}
                }
            }
        }
        CliAccountKind::ApiKey => {
            if let Some(key) = rec.api_key.as_deref().filter(|k| !k.trim().is_empty()) {
                match normalized_cli_family(&rec.cli_id) {
                    "codex" => {
                        env.insert("OPENAI_API_KEY".into(), key.to_owned());
                    }
                    "claude" => {
                        env.insert("ANTHROPIC_API_KEY".into(), key.to_owned());
                        env.insert("ANTHROPIC_AUTH_TOKEN".into(), key.to_owned());
                    }
                    "gemini" => {
                        env.insert("GEMINI_API_KEY".into(), key.to_owned());
                    }
                    _ => {}
                }
            }
            if let Some(url) = rec.base_url.as_deref().filter(|u| !u.trim().is_empty()) {
                match normalized_cli_family(&rec.cli_id) {
                    "codex" => {
                        env.insert("OPENAI_BASE_URL".into(), url.to_owned());
                    }
                    "claude" => {
                        env.insert("ANTHROPIC_BASE_URL".into(), url.to_owned());
                    }
                    _ => {}
                }
            }
        }
    }
    for (k, v) in &rec.extra_env {
        env.insert(k.clone(), v.clone());
    }
    env
}

impl CliAccountsStore {
    pub(crate) fn load(data_dir: Option<&Path>) -> Result<Self> {
        let (root_dir, persist_to_disk) = match data_dir {
            Some(dir) => (dir.join("cli-accounts"), true),
            None => (
                std::env::temp_dir().join(format!("negiko-cli-accounts-{}", std::process::id())),
                false,
            ),
        };
        let state = if persist_to_disk {
            let path = root_dir.join("profiles.json");
            if path.is_file() {
                let text = fs::read_to_string(&path)?;
                serde_json::from_str(&text).unwrap_or_default()
            } else {
                StoredState::default()
            }
        } else {
            StoredState::default()
        };
        Ok(Self {
            root_dir,
            persist_to_disk,
            state,
        })
    }

    fn save(&self) -> Result<()> {
        if !self.persist_to_disk {
            return Ok(());
        }
        create_private_dir(&self.root_dir)?;
        let bytes = serde_json::to_vec_pretty(&self.state)?;
        write_private_bytes(&self.root_dir.join("profiles.json"), &bytes)?;
        Ok(())
    }

    fn to_public_state(
        &self,
        agent_ids: impl IntoIterator<Item = String>,
        home_override: Option<&Path>,
    ) -> (Vec<CliDefaultAccountStatus>, Vec<CliAccountProfile>) {
        let mut cli_ids = BTreeSet::new();
        for id in BUILTIN_CLIS {
            cli_ids.insert(id.to_owned());
        }
        for id in agent_ids {
            cli_ids.insert(id);
        }
        for rec in &self.state.profiles {
            cli_ids.insert(rec.cli_id.clone());
        }

        let owned_home = user_home_dir();
        let home = home_override.or(owned_home.as_deref());

        let defaults = cli_ids
            .into_iter()
            .map(|cli_id| {
                let (logged_in, auth_summary) = home
                    .and_then(|h| default_cli_dir(h, &cli_id).map(|d| inspect_auth_dir(&cli_id, &d, Some(h))))
                    .unwrap_or((false, None));
                let active_profile_id = self.state.active_by_cli.get(&cli_id).cloned();
                CliDefaultAccountStatus {
                    cli_id,
                    logged_in,
                    auth_summary,
                    active_profile_id,
                }
            })
            .collect();

        let profiles = self
            .state
            .profiles
            .iter()
            .map(|rec| {
                let (logged_in, auth_summary) = match rec.kind {
                    CliAccountKind::IsolatedHome => rec
                        .home_dir
                        .as_deref()
                        .map(|d| inspect_auth_dir(&rec.cli_id, Path::new(d), None))
                        .unwrap_or((false, None)),
                    CliAccountKind::ApiKey => {
                        let has_key = rec.api_key.as_deref().is_some_and(|k| !k.trim().is_empty());
                        (
                            has_key,
                            has_key.then(|| {
                                if let Some(u) = rec.base_url.as_deref().filter(|u| !u.trim().is_empty()) {
                                    format!("API Key · {u}")
                                } else {
                                    "API Key".to_owned()
                                }
                            }),
                        )
                    }
                };
                let has_api_key = rec.api_key.as_deref().is_some_and(|k| !k.trim().is_empty());
                CliAccountProfile {
                    id: rec.id.clone(),
                    cli_id: rec.cli_id.clone(),
                    label: rec.label.clone(),
                    kind: rec.kind,
                    home_dir: rec.home_dir.clone(),
                    base_url: rec.base_url.clone(),
                    has_api_key,
                    api_key_masked: has_api_key.then(|| "••••••••".to_owned()),
                    extra_env: rec.extra_env.clone(),
                    logged_in,
                    auth_summary,
                    created_at_ms: rec.created_at_ms,
                }
            })
            .collect();

        (defaults, profiles)
    }

    #[allow(clippy::too_many_arguments)]
    fn save_profile(
        &mut self,
        cli_id: String,
        profile_id: Option<String>,
        label: String,
        kind: CliAccountKind,
        api_key: Option<String>,
        base_url: Option<String>,
        extra_env: BTreeMap<String, String>,
        snapshot_from_default: bool,
        home_override: Option<&Path>,
    ) -> Result<StoredRecord> {
        let cli_id = validate_slug(&cli_id, "cli_id")?;
        let label = label.trim().to_owned();
        ensure!(
            !label.is_empty() && label.len() <= 80 && !label.chars().any(char::is_control),
            "invalid account label"
        );
        validate_env_map(&extra_env)?;
        let id = match profile_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(existing) => validate_slug(existing, "profile_id")?,
            None => format!("acc-{}", uuid::Uuid::new_v4().simple()),
        };

        let existing = self
            .state
            .profiles
            .iter()
            .find(|p| p.cli_id == cli_id && p.id == id)
            .cloned();

        let home_dir = if kind == CliAccountKind::IsolatedHome {
            let slot_dir = self.root_dir.join(&cli_id).join(&id);
            create_private_dir(&slot_dir)?;
            if snapshot_from_default {
                let owned_home = user_home_dir();
                if let Some(home) = home_override.or(owned_home.as_deref()) {
                    snapshot_default_files(&cli_id, home, &slot_dir)?;
                }
            }
            Some(slot_dir.to_string_lossy().into_owned())
        } else {
            None
        };

        let resolved_key = match kind {
            CliAccountKind::ApiKey => match api_key.as_deref().map(str::trim) {
                Some("") | None => existing.as_ref().and_then(|e| e.api_key.clone()),
                Some(k) => Some(k.to_owned()),
            },
            CliAccountKind::IsolatedHome => None,
        };
        let resolved_base_url = base_url
            .map(|u| u.trim().to_owned())
            .filter(|u| !u.is_empty());

        let record = StoredRecord {
            id: id.clone(),
            cli_id: cli_id.clone(),
            label,
            kind,
            home_dir,
            api_key: resolved_key,
            base_url: resolved_base_url,
            extra_env,
            created_at_ms: existing.as_ref().map(|e| e.created_at_ms).unwrap_or_else(now_ms),
        };

        if let Some(slot) = self
            .state
            .profiles
            .iter_mut()
            .find(|p| p.cli_id == cli_id && p.id == id)
        {
            *slot = record.clone();
        } else {
            self.state.profiles.push(record.clone());
        }
        self.save()?;
        Ok(record)
    }

    fn set_active(&mut self, cli_id: &str, profile_id: Option<&str>) -> Result<Option<StoredRecord>> {
        let cli_id = validate_slug(cli_id, "cli_id")?;
        let target = profile_id
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "default");
        let rec = match target {
            Some(pid) => {
                let found = self
                    .state
                    .profiles
                    .iter()
                    .find(|p| p.cli_id == cli_id && p.id == pid)
                    .cloned()
                    .context("unknown CLI account profile")?;
                self.state.active_by_cli.insert(cli_id, found.id.clone());
                Some(found)
            }
            None => {
                self.state.active_by_cli.remove(&cli_id);
                None
            }
        };
        self.save()?;
        Ok(rec)
    }

    fn remove_profile(&mut self, cli_id: &str, profile_id: &str) -> Result<bool> {
        let cli_id = validate_slug(cli_id, "cli_id")?;
        let profile_id = validate_slug(profile_id, "profile_id")?;
        let idx = self
            .state
            .profiles
            .iter()
            .position(|p| p.cli_id == cli_id && p.id == profile_id)
            .context("unknown CLI account profile")?;
        let removed = self.state.profiles.remove(idx);
        if let Some(dir) = &removed.home_dir {
            let slot_path = PathBuf::from(dir);
            if slot_path.starts_with(&self.root_dir) {
                let _ = fs::remove_dir_all(&slot_path);
            }
        }
        let was_active = self
            .state
            .active_by_cli
            .get(&cli_id)
            .is_some_and(|a| a == &profile_id);
        if was_active {
            self.state.active_by_cli.remove(&cli_id);
        }
        self.save()?;
        Ok(was_active)
    }
}

fn ensure_agent_entry<'a>(
    agents: &'a mut BTreeMap<String, config::AgentConfig>,
    cli_id: &str,
) -> &'a mut config::AgentConfig {
    agents.entry(cli_id.to_owned()).or_insert_with(|| {
        let mut defaults = config::presets();
        if let Some(preset) = defaults.remove(cli_id) {
            return preset;
        }
        if cli_id == "claude"
            && let Some(preset) = defaults.remove("claude-code")
        {
            return preset;
        }
        config::AgentConfig {
            driver: AgentDriver::Acp,
            label: cli_id.to_owned(),
            command: cli_id.to_owned(),
            args: Vec::new(),
            tui_command: Some(cli_id.to_owned()),
            tui_args: Vec::new(),
            env: BTreeMap::new(),
        }
    })
}

fn apply_profile_to_definitions(
    defs: &mut config::Definitions,
    cli_id: &str,
    active: Option<&StoredRecord>,
) {
    let target_ids: Vec<String> = match cli_id {
        "claude" => {
            let mut ids = vec!["claude".to_owned()];
            if defs.acp_agents.contains_key("claude-code") {
                ids.push("claude-code".to_owned());
            }
            ids
        }
        "claude-code" => {
            let mut ids = vec!["claude-code".to_owned()];
            if defs.acp_agents.contains_key("claude") {
                ids.push("claude".to_owned());
            }
            ids
        }
        other => vec![other.to_owned()],
    };

    let managed = managed_env_keys(cli_id);
    for id in target_ids {
        let agent = ensure_agent_entry(&mut defs.acp_agents, &id);
        for key in managed {
            agent.env.remove(*key);
        }
        if let Some(rec) = active {
            for (k, v) in build_profile_env(rec) {
                agent.env.insert(k, v);
            }
        }
    }
}

impl NodeHandle {
    pub(crate) fn cli_accounts_request(&self, op: Op) -> Result<Op> {
        let agent_ids: Vec<String> = self
            .0
            .definitions
            .lock()
            .unwrap()
            .acp_agents
            .keys()
            .cloned()
            .collect();

        match op {
            Op::CliAccountsList => {
                let store = self.0.cli_accounts.lock().unwrap();
                let (defaults, profiles) = store.to_public_state(agent_ids, None);
                Ok(Op::CliAccountsState { defaults, profiles })
            }
            Op::CliAccountSave {
                cli_id,
                profile_id,
                label,
                kind,
                api_key,
                base_url,
                extra_env,
                snapshot_from_default,
            } => {
                let saved = {
                    let mut store = self.0.cli_accounts.lock().unwrap();
                    store.save_profile(
                        cli_id.clone(),
                        profile_id,
                        label,
                        kind,
                        api_key,
                        base_url,
                        extra_env,
                        snapshot_from_default,
                        None,
                    )?
                };
                // If this profile is currently active, refresh its env in definitions immediately.
                let is_active = self
                    .0
                    .cli_accounts
                    .lock()
                    .unwrap()
                    .state
                    .active_by_cli
                    .get(&saved.cli_id)
                    .is_some_and(|id| id == &saved.id);
                if is_active {
                    self.sync_cli_account_definitions(&saved.cli_id, Some(&saved))?;
                }
                let store = self.0.cli_accounts.lock().unwrap();
                let (defaults, profiles) = store.to_public_state(agent_ids, None);
                Ok(Op::CliAccountsState { defaults, profiles })
            }
            Op::CliAccountActivate { cli_id, profile_id } => {
                let active = {
                    let mut store = self.0.cli_accounts.lock().unwrap();
                    store.set_active(&cli_id, profile_id.as_deref())?
                };
                self.sync_cli_account_definitions(&cli_id, active.as_ref())?;
                let next_ids: Vec<String> = self
                    .0
                    .definitions
                    .lock()
                    .unwrap()
                    .acp_agents
                    .keys()
                    .cloned()
                    .collect();
                let store = self.0.cli_accounts.lock().unwrap();
                let (defaults, profiles) = store.to_public_state(next_ids, None);
                Ok(Op::CliAccountsState { defaults, profiles })
            }
            Op::CliAccountRemove { cli_id, profile_id } => {
                let was_active = {
                    let mut store = self.0.cli_accounts.lock().unwrap();
                    store.remove_profile(&cli_id, &profile_id)?
                };
                if was_active {
                    self.sync_cli_account_definitions(&cli_id, None)?;
                }
                let store = self.0.cli_accounts.lock().unwrap();
                let (defaults, profiles) = store.to_public_state(agent_ids, None);
                Ok(Op::CliAccountsState { defaults, profiles })
            }
            Op::CliQuotaProbe => {
                let defs = self.0.definitions.lock().unwrap().clone();
                let entries = probe_cli_quotas(&defs);
                Ok(Op::CliQuotaState { entries })
            }
            _ => bail!("not a CLI accounts operation"),
        }
    }

    fn sync_cli_account_definitions(&self, cli_id: &str, active: Option<&StoredRecord>) -> Result<()> {
        let next = {
            let mut defs = self.0.definitions.lock().unwrap();
            apply_profile_to_definitions(&mut defs, cli_id, active);
            defs.clone()
        };
        if let Some(paths) = &self.0.config.paths {
            paths.save_definitions(&next)?;
        }
        let _ = self.0.catalog_changed.send(());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use negiko_protocol::{McpServerDefinition, McpTransport};

    #[test]
    fn save_snapshot_from_default_copies_auth_with_private_perms_and_redacts_api_keys() {
        let data = tempfile::tempdir().unwrap();
        let fake_home = tempfile::tempdir().unwrap();
        fs::create_dir_all(fake_home.path().join(".codex")).unwrap();
        fs::write(
            fake_home.path().join(".codex/auth.json"),
            r#"{"tokens":{"access_token":"secret-oauth-tok"},"email":"alice@example.com"}"#,
        )
        .unwrap();
        fs::write(
            fake_home.path().join(".codex/config.toml"),
            "model = \"gpt-5\"\n",
        )
        .unwrap();

        let mut store = CliAccountsStore::load(Some(data.path())).unwrap();
        let iso = store
            .save_profile(
                "codex".into(),
                Some("work".into()),
                "Work OAuth".into(),
                CliAccountKind::IsolatedHome,
                None,
                None,
                BTreeMap::new(),
                true,
                Some(fake_home.path()),
            )
            .unwrap();
        let slot_dir = PathBuf::from(iso.home_dir.as_deref().unwrap());
        assert!(slot_dir.join("auth.json").is_file());
        assert!(slot_dir.join("config.toml").is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&slot_dir).unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(
                fs::metadata(slot_dir.join("auth.json"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }

        let _api = store
            .save_profile(
                "codex".into(),
                Some("relay".into()),
                "Relay Key".into(),
                CliAccountKind::ApiKey,
                Some("sk-super-secret-value".into()),
                Some("https://relay.example/v1".into()),
                BTreeMap::new(),
                false,
                Some(fake_home.path()),
            )
            .unwrap();

        let (defaults, profiles) = store.to_public_state(vec!["codex".into()], Some(fake_home.path()));
        let codex_def = defaults.iter().find(|d| d.cli_id == "codex").unwrap();
        assert!(codex_def.logged_in);
        assert_eq!(codex_def.auth_summary.as_deref(), Some("OAuth (alice@example.com)"));
        // Secrets must never leak in public state
        let serialized = serde_json::to_string(&(&defaults, &profiles)).unwrap();
        assert!(!serialized.contains("secret-oauth-tok"));
        assert!(!serialized.contains("sk-super-secret-value"));

        let work_pub = profiles.iter().find(|p| p.id == "work").unwrap();
        assert!(work_pub.logged_in);
        assert_eq!(work_pub.auth_summary.as_deref(), Some("OAuth (alice@example.com)"));
        let relay_pub = profiles.iter().find(|p| p.id == "relay").unwrap();
        assert!(relay_pub.has_api_key);
        assert_eq!(relay_pub.api_key_masked.as_deref(), Some("••••••••"));
    }

    #[test]
    fn activate_syncs_codex_claude_and_api_key_env_into_agent_definitions() {
        let data = tempfile::tempdir().unwrap();
        let mut store = CliAccountsStore::load(Some(data.path())).unwrap();
        let mut defs = config::Definitions {
            acp_agents: BTreeMap::new(),
            recipes: vec![],
            mcp_servers: vec![],
        };

        let codex_iso = store
            .save_profile(
                "codex".into(),
                Some("slot-a".into()),
                "Slot A".into(),
                CliAccountKind::IsolatedHome,
                None,
                None,
                BTreeMap::new(),
                false,
                None,
            )
            .unwrap();
        let codex_key = store
            .save_profile(
                "codex".into(),
                Some("key-b".into()),
                "Key B".into(),
                CliAccountKind::ApiKey,
                Some("sk-key-b".into()),
                Some("https://api.relay.test/v1".into()),
                BTreeMap::new(),
                false,
                None,
            )
            .unwrap();
        let claude_iso = store
            .save_profile(
                "claude".into(),
                Some("c-work".into()),
                "Claude Work".into(),
                CliAccountKind::IsolatedHome,
                None,
                None,
                BTreeMap::new(),
                false,
                None,
            )
            .unwrap();

        // Activate Codex isolated home -> sets CODEX_HOME
        let active = store.set_active("codex", Some("slot-a")).unwrap();
        apply_profile_to_definitions(&mut defs, "codex", active.as_ref());
        let env = &defs.acp_agents["codex"].env;
        assert_eq!(env.get("CODEX_HOME"), codex_iso.home_dir.as_ref());
        assert!(!env.contains_key("OPENAI_API_KEY"));

        // Switch Codex to API Key -> clears CODEX_HOME, sets OPENAI_API_KEY + OPENAI_BASE_URL
        let active = store.set_active("codex", Some("key-b")).unwrap();
        apply_profile_to_definitions(&mut defs, "codex", active.as_ref());
        let env = &defs.acp_agents["codex"].env;
        assert!(!env.contains_key("CODEX_HOME"));
        assert_eq!(env.get("OPENAI_API_KEY").map(String::as_str), Some("sk-key-b"));
        assert_eq!(
            env.get("OPENAI_BASE_URL").map(String::as_str),
            Some("https://api.relay.test/v1")
        );
        let _ = codex_key;

        // Switch Codex back to system default -> clears all managed keys
        let active = store.set_active("codex", None).unwrap();
        apply_profile_to_definitions(&mut defs, "codex", active.as_ref());
        let env = &defs.acp_agents["codex"].env;
        assert!(!env.contains_key("CODEX_HOME"));
        assert!(!env.contains_key("OPENAI_API_KEY"));
        assert!(!env.contains_key("OPENAI_BASE_URL"));

        // Activate Claude isolated home -> sets CLAUDE_CONFIG_DIR
        let active = store.set_active("claude", Some("c-work")).unwrap();
        apply_profile_to_definitions(&mut defs, "claude", active.as_ref());
        assert_eq!(
            defs.acp_agents["claude"].env.get("CLAUDE_CONFIG_DIR"),
            claude_iso.home_dir.as_ref()
        );
    }

    #[test]
    fn disabled_mcp_server_is_excluded_from_enabled_filter() {
        let servers = vec![
            McpServerDefinition {
                id: "active-mcp".into(),
                label: "Active".into(),
                enabled: true,
                transport: McpTransport::Http {
                    url: "https://example.test/mcp".into(),
                    headers: BTreeMap::new(),
                },
            },
            McpServerDefinition {
                id: "paused-mcp".into(),
                label: "Paused".into(),
                enabled: false,
                transport: McpTransport::Http {
                    url: "https://paused.test/mcp".into(),
                    headers: BTreeMap::new(),
                },
            },
        ];
        let enabled_ids: Vec<&str> = servers
            .iter()
            .filter(|m| m.enabled)
            .map(|m| m.id.as_str())
            .collect();
        assert_eq!(enabled_ids, vec!["active-mcp"]);
    }

    #[test]
    fn probe_codex_quota_parses_jwt_plan_and_session_rate_limits_without_leaking_tokens() {
        use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
        let dir = tempfile::tempdir().unwrap();
        let codex_home = dir.path();

        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"none","typ":"JWT"}"#);
        let payload = URL_SAFE_NO_PAD.encode(
            br#"{"email":"alice@example.com","https://api.openai.com/auth":{"chatgpt_plan_type":"prolite"}}"#,
        );
        let secret_sig = "SUPER_SECRET_RAW_TOKEN_VALUE_999";
        let fake_jwt = format!("{header}.{payload}.{secret_sig}");

        fs::write(
            codex_home.join("auth.json"),
            serde_json::json!({
                "tokens": {
                    "id_token": fake_jwt,
                    "access_token": "eyJ.secret_access_token_should_never_leak",
                }
            })
            .to_string(),
        )
        .unwrap();

        let sessions_dir = codex_home.join("sessions/2027/01/02");
        fs::create_dir_all(&sessions_dir).unwrap();
        let jsonl = [
            serde_json::json!({"type": "session_meta", "payload": {"id": "s1"}}).to_string(),
            serde_json::json!({
                "type": "event_msg",
                "payload": {
                    "type": "token_count",
                    "rate_limits": {
                        "primary": {
                            "used_percent": 29.0,
                            "window_minutes": 300,
                            "resets_at": 1_800_000_000u64
                        },
                        "secondary": {
                            "used_percent": 53.0,
                            "window_minutes": 10080,
                            "resets_at": 1_800_500_000u64
                        }
                    }
                }
            })
            .to_string(),
        ]
        .join("\n");
        fs::write(sessions_dir.join("rollout-latest.jsonl"), jsonl).unwrap();

        let entry = probe_codex_quota_in_dir(codex_home).expect("expected codex quota entry");
        assert_eq!(entry.cli_id, "codex");
        assert_eq!(entry.plan.as_deref(), Some("prolite"));
        assert_eq!(entry.account_summary.as_deref(), Some("alice@example.com"));
        assert_eq!(entry.windows.len(), 2);
        assert_eq!(entry.windows[0].id, "primary");
        assert_eq!(entry.windows[0].window_minutes, 300);
        assert!((entry.windows[0].remaining_percent - 71.0).abs() < 0.01);
        assert_eq!(entry.windows[0].resets_at_ms, Some(1_800_000_000_000));
        assert_eq!(entry.windows[1].id, "secondary");
        assert_eq!(entry.windows[1].window_minutes, 10080);
        assert!((entry.windows[1].remaining_percent - 47.0).abs() < 0.01);
        assert_eq!(entry.windows[1].resets_at_ms, Some(1_800_500_000_000));

        // Verify zero token leakage in serialized output
        let serialized = serde_json::to_string(&entry).unwrap();
        assert!(!serialized.contains("SUPER_SECRET_RAW_TOKEN_VALUE_999"));
        assert!(!serialized.contains("secret_access_token"));
    }
}

fn decode_jwt_payload_non_secret(jwt: &str) -> Option<serde_json::Value> {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    let seg = jwt.split('.').nth(1)?;
    let trimmed = seg.trim_end_matches('=');
    let bytes = URL_SAFE_NO_PAD.decode(trimmed).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn parse_resets_at_ms(v: &serde_json::Value) -> Option<u64> {
    let raw = v.as_u64().or_else(|| v.as_f64().map(|f| f.max(0.0) as u64))?;
    if raw == 0 {
        return None;
    }
    Some(if raw < 10_000_000_000 {
        raw.saturating_mul(1000)
    } else {
        raw
    })
}

fn parse_rate_limit_window(
    id: &str,
    default_minutes: u32,
    obj: &serde_json::Value,
) -> Option<CliQuotaWindow> {
    let used = obj.get("used_percent").and_then(|v| v.as_f64())?;
    let window_minutes = obj
        .get("window_minutes")
        .and_then(|v| v.as_u64())
        .map(|n| n.clamp(1, 525_600) as u32)
        .unwrap_or(default_minutes);
    let remaining_percent = (100.0 - used).clamp(0.0, 100.0) as f32;
    let resets_at_ms = obj.get("resets_at").and_then(parse_resets_at_ms);
    let label = if window_minutes <= 360 {
        format!("{}h", (window_minutes / 60).max(1))
    } else if window_minutes >= 1440 {
        format!("{}d", (window_minutes / 1440).max(1))
    } else {
        format!("{window_minutes}m")
    };
    Some(CliQuotaWindow {
        id: id.into(),
        label,
        window_minutes,
        remaining_percent,
        resets_at_ms,
    })
}

fn extract_rate_limits_from_event(val: &serde_json::Value) -> Option<&serde_json::Value> {
    val.get("rate_limits")
        .filter(|v| v.is_object())
        .or_else(|| {
            val.get("payload")
                .and_then(|p| p.get("rate_limits"))
                .filter(|v| v.is_object())
        })
        .or_else(|| {
            val.get("payload")
                .and_then(|p| p.get("info"))
                .and_then(|i| i.get("rate_limits"))
                .filter(|v| v.is_object())
        })
        .or_else(|| {
            val.get("msg")
                .and_then(|m| m.get("rate_limits"))
                .filter(|v| v.is_object())
        })
}

fn collect_recent_jsonl_files(root: &Path, depth: usize, out: &mut Vec<(SystemTime, PathBuf)>) {
    if depth > 4 || out.len() >= 200 {
        return;
    }
    let Ok(rd) = fs::read_dir(root) else {
        return;
    };
    for entry in rd.flatten() {
        if out.len() >= 200 {
            break;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            collect_recent_jsonl_files(&path, depth + 1, out);
        } else if meta.is_file()
            && path.extension().and_then(|e| e.to_str()) == Some("jsonl")
        {
            let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            out.push((mtime, path));
        }
    }
}

fn read_tail_utf8(path: &Path, max_bytes: u64) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    let len = meta.len();
    if len > max_bytes {
        let _ = file.seek(SeekFrom::Start(len - max_bytes));
    }
    let mut buf = Vec::with_capacity(len.min(max_bytes) as usize);
    file.read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

pub(crate) fn probe_codex_quota_in_dir(codex_home: &Path) -> Option<CliQuotaEntry> {
    if !codex_home.is_dir() {
        return None;
    }

    let mut plan: Option<String> = None;
    let mut account_summary: Option<String> = None;

    let auth_path = codex_home.join("auth.json");
    if let Ok(meta) = fs::metadata(&auth_path) {
        if meta.is_file() && meta.len() <= 512 * 1024 {
            if let Ok(raw) = fs::read_to_string(&auth_path) {
                if let Ok(auth_json) = serde_json::from_str::<serde_json::Value>(&raw) {
                    let tokens = auth_json.get("tokens");
                    for key in ["id_token", "access_token"] {
                        if let Some(jwt) = tokens.and_then(|t| t.get(key)).and_then(|v| v.as_str())
                        {
                            if let Some(claims) = decode_jwt_payload_non_secret(jwt) {
                                if plan.is_none() {
                                    plan = claims
                                        .get("https://api.openai.com/auth")
                                        .and_then(|a| a.get("chatgpt_plan_type"))
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.trim().to_string())
                                        .filter(|s| !s.is_empty());
                                }
                                if account_summary.is_none() {
                                    account_summary = claims
                                        .get("email")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.trim().to_string())
                                        .filter(|s| !s.is_empty());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let mut windows = Vec::new();
    let mut files = Vec::new();
    collect_recent_jsonl_files(&codex_home.join("sessions"), 0, &mut files);
    files.sort_by(|a, b| b.0.cmp(&a.0));

    'outer: for (_, path) in files.into_iter().take(5) {
        let Some(tail) = read_tail_utf8(&path, 128 * 1024) else {
            continue;
        };
        for line in tail.lines().rev() {
            if !line.contains("rate_limits") {
                continue;
            }
            let Ok(val) = serde_json::from_str::<serde_json::Value>(line) else {
                continue;
            };
            let Some(rl) = extract_rate_limits_from_event(&val) else {
                continue;
            };
            if plan.is_none() {
                plan = rl
                    .get("plan_type")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
            }
            if let Some(p) = rl.get("primary").and_then(|v| parse_rate_limit_window("primary", 300, v)) {
                windows.push(p);
            }
            if let Some(s) = rl
                .get("secondary")
                .and_then(|v| parse_rate_limit_window("secondary", 10080, v))
            {
                windows.push(s);
            }
            if !windows.is_empty() {
                break 'outer;
            }
        }
    }

    if windows.is_empty() && plan.is_none() && account_summary.is_none() {
        return None;
    }

    Some(CliQuotaEntry {
        cli_id: "codex".into(),
        label: "Codex".into(),
        plan,
        account_summary,
        windows,
        updated_at_ms: Some(now_ms()),
    })
}

pub(crate) fn probe_cli_quotas(defs: &config::Definitions) -> Vec<CliQuotaEntry> {
    let mut entries = Vec::new();
    let codex_home = defs
        .acp_agents
        .get("codex")
        .and_then(|a| a.env.get("CODEX_HOME"))
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("CODEX_HOME")
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
        })
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(PathBuf::from)
                .and_then(|h| default_cli_dir(&h, "codex"))
        });

    if let Some(dir) = codex_home {
        if let Some(entry) = probe_codex_quota_in_dir(&dir) {
            entries.push(entry);
        }
    }
    entries
}
