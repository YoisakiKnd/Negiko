//! Credentials live only in the local vault. Never log upstream bodies or request URLs.
use crate::{
    Core, NodeHandle, Op, Origin,
    secrets_vault::{Redactions, SecretsVault, is_placeholder},
    settings_store::{load, save},
};
use anyhow::{Context, Result, bail, ensure};
use futures_util::TryStreamExt;
use negiko_llm::LlmRequest;
use negiko_protocol::{
    CanonicalMessage, CanonicalThread, ChannelKind as Kind, ChannelTargetKind, ContentBlock,
    ImChannelProfile as Profile, ProviderProfile, ProviderScope, Role, UnifiedEvent,
};
use reqwest::{RequestBuilder, Url};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
    sync::{Arc, Weak},
    time::{Duration, Instant},
};
use tokio::{
    task::JoinHandle,
    time::{sleep, timeout},
};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Channels {
    profiles: Vec<Profile>,
    workers: HashMap<String, JoinHandle<()>>,
}
impl Drop for Channels {
    fn drop(&mut self) {
        for worker in self.workers.values() {
            worker.abort();
        }
    }
}
impl Channels {
    pub fn load(dir: &Path) -> Result<Self> {
        let mut profiles: Vec<Profile> = load(&dir.join("channels.json"))?.unwrap_or_default();
        for p in &mut profiles {
            validate(p)?;
            p.connected = false;
            p.last_error = None;
        }
        Ok(Self {
            profiles,
            workers: HashMap::new(),
        })
    }
    fn stop(&mut self, id: &str) {
        if let Some(worker) = self.workers.remove(id) {
            worker.abort();
        }
    }
}

pub(super) fn endpoint(raw: &str) -> Result<Url> {
    let url = Url::parse(raw).context("invalid endpoint")?;
    // Check the spelling as well as the parsed host: URL parsing normalizes
    // alternate IPv4 formats such as 127.1 and accepts missing slashes.
    let loopback = raw.strip_prefix("http://").is_some_and(|s| {
        matches!(
            s.split([':', '/', '?']).next(),
            Some("127.0.0.1" | "localhost")
        )
    });
    ensure!(
        url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && (raw.starts_with("https://")
                || (loopback && matches!(url.host_str(), Some("127.0.0.1" | "localhost")))),
        "use HTTPS or loopback HTTP without URL credentials"
    );
    Ok(url)
}
fn reference(name: &str) -> String {
    if is_placeholder(name) {
        name.into()
    } else {
        format!("${{SECRET:{name}}}")
    }
}
fn validate(p: &Profile) -> Result<()> {
    ensure!(
        !p.id.trim().is_empty() && !p.name.trim().is_empty(),
        "missing channel ID or name"
    );
    if let Some(name) = &p.token_secret {
        ensure!(
            is_placeholder(&reference(name)),
            "token_secret must be a vault name, not a token"
        );
    }
    if let Some(base) = &p.api_base {
        let url = endpoint(base)?;
        ensure!(
            url.query().is_none()
                && !base.contains('$')
                && !url.path().contains(':')
                && !url.path().contains("/webhooks/"),
            "api_base must not contain credentials"
        );
    }
    if let Some(hook) = &p.webhook_url
        && !is_placeholder(hook)
    {
        let mut rest = hook.as_str();
        while let Some((_, tail)) = rest.split_once("${SECRET:") {
            let (key, after) = tail
                .split_once('}')
                .context("invalid webhook vault reference")?;
            ensure!(
                is_placeholder(&reference(key)),
                "invalid webhook vault reference"
            );
            rest = after;
        }
        let url = endpoint(hook)?;
        // A production webhook path is itself usually a bearer credential.
        // Store the entire URL in the vault, or put its secret suffix there.
        let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost"));
        ensure!(
            (local
                && url.query().is_none()
                && !url.path().contains(':')
                && !url.path().contains("/webhooks/")
                && !url.path().contains("/bot/v2/hook/"))
                || (hook.contains("${SECRET:") && rest.is_empty())
                || (url.path() == "/" && url.query().is_none() && p.kind == Kind::Webhook),
            "use a vault reference for the webhook URL or its secret suffix"
        );
    }
    Ok(())
}

impl NodeHandle {
    pub(super) fn active_provider(&self, id: Option<&str>) -> Result<ProviderProfile> {
        self.0
            .providers
            .lock()
            .unwrap()
            .iter()
            .find(|p| {
                p.scope == ProviderScope::Local
                    && !p.disabled
                    && id.is_none_or(|id| p.provider_id == id)
            })
            .cloned()
            .context("no matching active local provider")
    }
    pub(super) fn start_channels(&self, changed_secret: Option<&str>) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let mut state = self.0.channels.lock().unwrap();
        let Channels { profiles, workers } = &mut *state;
        for p in profiles.iter_mut().filter(|p| {
            p.enabled && p.kind == Kind::Telegram && p.target_kind != ChannelTargetKind::CronOnly
        }) {
            let Some(name) = p.token_secret.as_deref() else {
                continue;
            };
            if changed_secret.is_some_and(|key| reference(key) == reference(name)) {
                if let Some(task) = workers.remove(&p.id) {
                    task.abort();
                }
                p.connected = false;
            }
            if workers.get(&p.id).is_some_and(|task| !task.is_finished()) {
                continue;
            }
            if self.0.intel.vault.lookup(name).is_err() {
                p.last_error = Some("Telegram token unavailable in vault".into());
                continue;
            }
            let weak = Arc::downgrade(&self.0);
            workers.insert(p.id.clone(), runtime.spawn(poll(weak, p.clone())));
        }
    }
    pub(super) async fn channels_request(&self, op: Op) -> Result<Op> {
        if let Op::ChannelsTestSend {
            channel_id,
            chat_id,
            text,
        } = op
        {
            let p = self
                .0
                .channels
                .lock()
                .unwrap()
                .profiles
                .iter()
                .find(|p| p.id == channel_id)
                .cloned()
                .context("unknown channel")?;
            let started = Instant::now();
            let result = deliver(&self.0, &p, chat_id.as_deref(), &text).await;
            return Ok(Op::ChannelsTestResult {
                channel_id,
                ok: result.is_ok(),
                detail: result
                    .err()
                    .map_or_else(|| "sent".into(), |e| e.to_string()),
                latency_ms: started.elapsed().as_millis() as u64,
            });
        }
        let mut state = self.0.channels.lock().unwrap();
        if !matches!(op, Op::ChannelsList) {
            let mut next = state.profiles.clone();
            let id = match op {
                Op::ChannelsUpsert { channel } => {
                    let mut p = *channel;
                    validate(&p)?;
                    p.last_error = None;
                    p.connected = false;
                    p.messages_handled = next
                        .iter()
                        .find(|item| item.id == p.id)
                        .map_or(0, |item| item.messages_handled);
                    let id = p.id.clone();
                    next.retain(|item| item.id != id);
                    next.push(p);
                    id
                }
                Op::ChannelsDelete { channel_id } => {
                    next.retain(|p| p.id != channel_id);
                    channel_id
                }
                _ => bail!("unknown channel operation"),
            };
            save(&self.0.intel.dir.join("channels.json"), &next)?;
            state.stop(&id);
            state.profiles = next;
        }
        drop(state);
        self.start_channels(None);
        Ok(Op::ChannelsEntries {
            channels: self.0.channels.lock().unwrap().profiles.clone(),
        })
    }
    pub(super) fn notify_cron(&self, name: &str, success: bool) {
        let status = if success { "success" } else { "error" };
        let summary = format!(
            "Cron: {} — {status}",
            name.chars().take(160).collect::<String>()
        );
        for p in self
            .0
            .channels
            .lock()
            .unwrap()
            .profiles
            .iter()
            .filter(|p| p.enabled && p.notify_cron)
        {
            let (node, p, summary) = (self.clone(), p.clone(), summary.clone());
            tokio::spawn(async move {
                let _ = deliver(&node.0, &p, None, &summary).await;
            });
        }
    }
}

fn expand(vault: &SecretsVault, template: String) -> Result<(String, Redactions)> {
    let mut map = BTreeMap::from([(String::new(), template)]);
    let mask =
        Redactions::resolve(&mut map, Some(vault)).context("channel credential unavailable")?;
    Ok((map.remove("").unwrap(), mask))
}
fn telegram(core: &Core, p: &Profile, method: &str) -> Result<(RequestBuilder, Redactions)> {
    let base = p
        .api_base
        .as_deref()
        .unwrap_or("https://api.telegram.org")
        .trim_end_matches('/');
    let name = p
        .token_secret
        .as_deref()
        .context("missing Telegram token reference")?;
    let (token, mask) = expand(&core.intel.vault, reference(name))?;
    ensure!(
        token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b":-_".contains(&b)),
        "invalid Telegram credential"
    );
    Ok((core.http.post(format!("{base}/bot{token}/{method}")), mask))
}
async fn post(request: RequestBuilder, mask: &Redactions, read_json: bool) -> Result<Value> {
    let mut response = request
        .send()
        .await
        .map_err(|_| anyhow::anyhow!("channel request failed"))?;
    if !response.status().is_success() {
        let mut msg = format!("channel HTTP {}", response.status().as_u16());
        mask.clean(&mut msg);
        bail!(msg);
    }
    if !read_json {
        return Ok(Value::Null);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .context("channel response interrupted")?
    {
        ensure!(
            bytes.len() + chunk.len() <= 4 << 20,
            "channel response too large"
        );
        bytes.extend_from_slice(&chunk);
    }
    let body: Value = serde_json::from_slice(&bytes).context("invalid channel response")?;
    ensure!(body["ok"] == true, "Telegram API rejected request");
    Ok(body)
}
async fn deliver(core: &Core, p: &Profile, chat: Option<&str>, text: &str) -> Result<()> {
    let chat = || {
        chat.or(p.default_chat_id.as_deref())
            .filter(|s| !s.is_empty())
            .context("missing chat ID")
    };
    let (request, mask, body) = match p.kind {
        Kind::Telegram => {
            let (req, mask) = telegram(core, p, "sendMessage")?;
            (req, mask, json!({"chat_id":chat()?,"text":text}))
        }
        Kind::Discord if p.webhook_url.is_none() => {
            let base = p
                .api_base
                .as_deref()
                .unwrap_or("https://discord.com/api/v10")
                .trim_end_matches('/');
            let (token, mask) = expand(
                &core.intel.vault,
                reference(
                    p.token_secret
                        .as_deref()
                        .context("missing Discord token reference")?,
                ),
            )?;
            let id = chat()?;
            ensure!(
                id.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'),
                "invalid Discord channel ID"
            );
            (
                core.http
                    .post(format!("{base}/channels/{id}/messages"))
                    .header("Authorization", format!("Bot {token}")),
                mask,
                json!({"content":text}),
            )
        }
        kind => {
            let (url, mask) = expand(
                &core.intel.vault,
                p.webhook_url.clone().context("missing webhook URL")?,
            )?;
            let body = match kind {
                Kind::Discord => json!({"content":text}),
                Kind::Feishu => json!({"msg_type":"text","content":{"text":text}}),
                _ => json!({"source":"negiko","channel_id":p.id,"text":text}),
            };
            (core.http.post(endpoint(&url)?), mask, body)
        }
    };
    post(request.json(&body), &mask, p.kind == Kind::Telegram).await?;
    Ok(())
}
fn authorized(p: &Profile, message: &Value) -> bool {
    let sender = &message["from"];
    let Some(id) = sender["id"].as_u64().filter(|id| *id > 0) else {
        return false;
    };
    if sender["is_bot"] == true || !message["sender_chat"].is_null() {
        return false;
    }
    let username = sender["username"].as_str().filter(|s| !s.is_empty());
    let id = id.to_string();
    p.allowed_senders.iter().any(|s| {
        s == &id
            || s.strip_prefix('@').is_some_and(|handle| {
                username.is_some_and(|user| user.eq_ignore_ascii_case(handle))
            })
    })
}
async fn answer(node: NodeHandle, p: &Profile, text: &str) -> Result<String> {
    match text
        .split_whitespace()
        .next()
        .and_then(|word| word.split('@').next())
    {
        Some("/ping" | "/status") => {
            let approvals = match node
                .mobile_request(Origin::Local, "", Op::MobilePendingApprovals)
                .await?
            {
                Op::MobileApprovalsState { items } => items.len(),
                _ => unreachable!(),
            };
            let sessions =
                node.0.bus.sessions.lock().unwrap().len() + node.0.turns.lock().unwrap().len();
            let saved = node.0.savings.snapshot(None).total_saved_tokens();
            return Ok(format!(
                "{} online | {sessions} active sessions | {approvals} approvals | {saved} tokens saved",
                node.0.config.node_name
            ));
        }
        Some("/help") => {
            return Ok(
                "/ping /status — node status; /help — this message. Send text to chat.".into(),
            );
        }
        _ => (),
    }
    let provider = node.active_provider(p.target_provider_id.as_deref())?;
    let client = node.0.client.clone();
    drop(node);
    let model = p
        .target_model
        .as_deref()
        .or_else(|| provider.models.first().map(|m| m.id.as_str()))
        .context("no channel model")?;
    let thread = CanonicalThread {
        id: Uuid::new_v4(),
        title: String::new(),
        messages: vec![CanonicalMessage {
            id: Uuid::new_v4(),
            role: Role::User,
            blocks: vec![ContentBlock::Text { text: text.into() }],
            created_at_ms: chrono::Utc::now().timestamp_millis(),
            model_tag: None,
        }],
    };
    let mut request = LlmRequest::new(model, &thread);
    request.system_prompt = p.system_prompt.clone();
    request.max_output_tokens = Some(1024);
    let mut events = client
        .stream_turn(
            &provider,
            provider.api_key.as_deref().unwrap_or_default(),
            &request,
        )
        .await?;
    let mut reply = String::new();
    while let Some(event) = events.try_next().await? {
        match event {
            UnifiedEvent::TextDelta { text } => {
                reply.push_str(&text);
                if reply.len() >= 16384 {
                    break;
                }
            }
            UnifiedEvent::Error { .. } => bail!("provider error"),
            _ => (),
        }
    }
    ensure!(!reply.trim().is_empty(), "empty reply");
    Ok(reply.chars().take(4096).collect())
}

fn update(weak: &Weak<Core>, p: &Profile, error: Option<&str>, handled: bool) {
    let Some(core) = weak.upgrade() else { return };
    let mut state = core.channels.lock().unwrap();
    // A replacement may already own this ID while the previous task is aborting.
    if !state
        .workers
        .get(&p.id)
        .is_some_and(|worker| worker.id() == tokio::task::id())
    {
        return;
    }
    if let Some(item) = state.profiles.iter_mut().find(|item| item.id == p.id) {
        item.connected = error.is_none();
        item.last_error = error.map(str::to_owned);
        if handled {
            item.messages_handled = item.messages_handled.saturating_add(1);
            let _ = save(&core.intel.dir.join("channels.json"), &state.profiles);
        }
    }
}
async fn poll(weak: Weak<Core>, p: Profile) {
    let mut offset = 0i64;
    let mut backoff = 1;
    loop {
        // Don't retain the node across long polls: dropping Core aborts all connectors.
        let Some(core) = weak.upgrade() else { break };
        let req = telegram(&core, &p, "getUpdates");
        drop(core);
        let Ok((req, mask)) = req else {
            update(&weak, &p, Some("Telegram credential unavailable"), false);
            break;
        };
        let result = post(
            req.json(&json!({"timeout":15,"offset":offset,"allowed_updates":["message"]})),
            &mask,
            true,
        )
        .await;
        let Some(updates) = result
            .as_ref()
            .ok()
            .and_then(|body| body["result"].as_array())
        else {
            update(&weak, &p, Some("Telegram polling failed"), false);
            sleep(Duration::from_secs(backoff)).await;
            backoff = (backoff * 2).min(60);
            continue;
        };
        backoff = 1;
        update(&weak, &p, None, false);
        for entry in updates {
            let Some(id) = entry["update_id"].as_i64().filter(|id| *id >= offset) else {
                continue;
            };
            offset = id.saturating_add(1);
            let msg = &entry["message"];
            if !authorized(&p, msg) {
                continue;
            }
            let (Some(chat), Some(text)) = (
                msg["chat"]["id"].as_i64(),
                msg["text"].as_str().filter(|s| !s.trim().is_empty()),
            ) else {
                continue;
            };
            let Some(core) = weak.upgrade() else { return };
            let reply = match timeout(Duration::from_secs(90), answer(NodeHandle(core), &p, text))
                .await
            {
                Ok(Ok(reply)) => reply,
                _ => "Unable to answer. Check the channel's model and provider settings.".into(),
            };
            let Some(core) = weak.upgrade() else { return };
            let sent = deliver(&core, &p, Some(&chat.to_string()), &reply)
                .await
                .is_ok();
            update(&weak, &p, (!sent).then_some("Telegram reply failed"), sent);
        }
        sleep(Duration::from_millis(150)).await;
    }
}
