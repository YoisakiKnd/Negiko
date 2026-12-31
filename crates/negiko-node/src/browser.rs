//! Browsers are isolated by transport and Bot thread. An approval never crosses
//! the tool boundary: the trusted local operator authorizes one exact retry.
use crate::{NodeHandle, Origin};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use negiko_browser::{
    BrowserDriverMode, BrowserEngineConfig, BrowserGate, BrowserOptions, BrowserOutput,
    BrowserRelay, BrowserSession, BrowserStep, OperatorDecision, validate_url_with_ports,
};
use negiko_protocol::{ControlOp as Op, PermissionKind, PermissionOption, UnifiedEvent};
use negiko_toksave::TokenSavingsLedger;
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{Mutex as AsyncMutex, OwnedSemaphorePermit, Semaphore},
    time::{Instant, sleep},
};
use uuid::Uuid;

const IDLE: Duration = Duration::from_secs(300);
#[derive(Clone, Copy, PartialEq)]
struct Owner {
    origin: Origin,
    thread: Option<Uuid>,
}
struct Tab {
    browser: Option<BrowserSession>,
    last: Instant,
    request: Option<crate::mobile_pairing::Gate>,
    grant: Option<OperatorDecision>,
    _permit: OwnedSemaphorePermit,
}
struct Slot {
    owner: Owner,
    _idle: tokio_util::sync::DropGuard,
    tab: AsyncMutex<Tab>,
}
type Tabs = Mutex<HashMap<Uuid, Arc<Slot>>>;
fn new_token() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}
fn validate_config(config: &BrowserEngineConfig) -> Result<()> {
    ensure!(
        (1..=8192).contains(&config.viewport_w) && (1..=8192).contains(&config.viewport_h),
        "invalid viewport"
    );
    ensure!(
        config.webp_quality <= 100 && !config.allowed_local_ports.contains(&0),
        "invalid quality or port"
    );
    if let Some(path) = &config.chrome_path {
        ensure!(
            std::path::Path::new(path).is_absolute(),
            "expected absolute browser path"
        );
    }
    Ok(())
}
pub struct BrowserSessionManager {
    config: AsyncMutex<BrowserEngineConfig>,
    path: Option<std::path::PathBuf>,
    relay: tokio::sync::OnceCell<BrowserRelay>,
    tabs: Arc<Tabs>,
    capacity: Arc<Semaphore>,
}
impl Default for BrowserSessionManager {
    fn default() -> Self {
        Self {
            config: Default::default(),
            path: None,
            relay: Default::default(),
            tabs: Default::default(),
            capacity: Arc::new(Semaphore::new(3)),
        }
    }
}
fn tool_op(name: &str, mut args: Value) -> Result<Op> {
    let spec = negiko_protocol::browser_tools()
        .into_iter()
        .find(|s| s.name == name)
        .context("unknown browser tool")?;
    let fields = args.as_object_mut().context("expected browser arguments")?;
    ensure!(
        fields
            .keys()
            .all(|k| spec.parameters["properties"].get(k).is_some()),
        "unknown browser tool field"
    );
    fields.insert("op".into(), name.replacen('_', ".", 1).into());
    Ok(serde_json::from_value(args)?)
}
impl BrowserSessionManager {
    pub(crate) fn new(path: Option<std::path::PathBuf>) -> Result<Self> {
        let config = crate::engine_load(path.as_deref())?;
        validate_config(&config)?;
        Ok(Self {
            path,
            config: AsyncMutex::new(config),
            ..Default::default()
        })
    }
    async fn relay(&self, restore: bool) -> Result<&BrowserRelay> {
        self.relay
            .get_or_try_init(|| async {
                let dir = std::env::var_os("HOME")
                    .or_else(|| std::env::var_os("USERPROFILE"))
                    .map(std::path::PathBuf::from)
                    .context("no home directory")?
                    .join("Negiko/browser-extension");
                let sync = restore && self.path.is_some() && dir.join("config.json").is_file();
                let relay = BrowserRelay::bind(dir, 0, new_token()).await?;
                // Refresh an already installed worker after a daemon restart (new port and token).
                if sync {
                    relay.export()?;
                }
                Ok(relay)
            })
            .await
    }
    async fn settings(&self, op: Op) -> Result<Op> {
        let mut config = self.config.lock().await;
        let relay = self
            .relay(config.driver == BrowserDriverMode::ExtensionRelay)
            .await?;
        match op {
            Op::BrowserConfigGet => (),
            Op::BrowserConfigSet { config: next } => {
                validate_config(&next)?;
                crate::engine_save(self.path.as_deref(), &next)?;
                *config = next;
                // A previous policy must not survive a port revocation or driver change.
                self.tabs
                    .lock()
                    .unwrap()
                    .retain(|_, slot| slot.owner.origin == Origin::Hub);
            }
            Op::BrowserRelayExport => relay.export()?,
            Op::BrowserRelayLaunch => relay.launch(config.chrome_path.as_ref().map(Into::into))?,
            Op::BrowserRelayToken => {
                return Ok(Op::BrowserRelayTokenValue {
                    token: relay.token(),
                });
            }
            Op::BrowserRelayRotateToken => {
                relay.rotate(new_token())?;
                if config.driver == BrowserDriverMode::ExtensionRelay {
                    self.tabs
                        .lock()
                        .unwrap()
                        .retain(|_, s| s.owner.origin == Origin::Hub);
                }
                return Ok(Op::BrowserRelayTokenValue {
                    token: relay.token(),
                });
            }
            _ => bail!("invalid browser settings operation"),
        }
        Ok(Op::BrowserConfigState {
            config: config.clone(),
            relay: relay.status(),
        })
    }
    pub(crate) fn clear_shared(&self) {
        self.tabs
            .lock()
            .unwrap()
            .retain(|_, s| s.owner.origin == Origin::Local)
    }
    /// Dedicated manager owned by one stdio MCP connection. No policy overrides.
    pub async fn tool(&self, name: &str, args: Value) -> Result<(Uuid, BrowserOutput)> {
        let (id, out, _) = self
            .run(
                Owner {
                    origin: Origin::Local,
                    thread: None,
                },
                tool_op(name, args)?,
            )
            .await?;
        Ok((id, out))
    }
    fn insert(&self, id: Uuid, owner: Owner, tab: Tab) {
        let done = tokio_util::sync::CancellationToken::new();
        let slot = Slot {
            owner,
            tab: AsyncMutex::new(tab),
            _idle: done.clone().drop_guard(),
        };
        self.tabs.lock().unwrap().insert(id, Arc::new(slot));
        let weak = Arc::downgrade(&self.tabs);
        tokio::spawn(async move {
            let mut delay = IDLE;
            loop {
                tokio::select! {_=sleep(delay)=>(),_=done.cancelled()=>break}
                let Some(tabs) = weak.upgrade() else { break };
                let mut map = tabs.lock().unwrap();
                let Some(entry) = map.get(&id) else { break };
                let elapsed = entry
                    .tab
                    .try_lock()
                    .ok()
                    .map(|t| t.last.elapsed())
                    .unwrap_or_default();
                if elapsed >= IDLE && Arc::strong_count(entry) == 1 {
                    map.remove(&id);
                    break;
                }
                delay = IDLE.saturating_sub(elapsed).max(Duration::from_secs(1));
            }
        });
    }
    fn slot(&self, id: Uuid) -> Result<Arc<Slot>> {
        self.tabs
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .context("unknown browser session")
    }
    fn decide(&self, id: Uuid, request_id: Uuid, allow: bool) -> Result<Owner> {
        let slot = self.slot(id)?;
        let mut tab = slot.tab.try_lock().context("browser busy")?;
        ensure!(
            tab.last.elapsed() < IDLE && tab.request.as_ref().is_some_and(|g| g.id == request_id),
            "unknown browser decision"
        );
        tab.request = None;
        tab.grant = tab.browser.as_mut().context("closed")?.decide(allow)?;
        Ok(slot.owner)
    }
    pub(super) fn approvals(&self) -> Vec<negiko_protocol::PendingApprovalSummary> {
        self.tabs
            .lock()
            .unwrap()
            .values()
            .filter_map(|slot| {
                let tab = slot.tab.try_lock().ok()?;
                if tab.last.elapsed() >= IDLE {
                    return None;
                }
                Some(tab.request.as_ref()?.summary("browser"))
            })
            .collect()
    }
    async fn run(
        &self,
        owner: Owner,
        op: Op,
    ) -> Result<(Uuid, BrowserOutput, Option<UnifiedEvent>)> {
        let id = match &op {
            Op::BrowserOpen {
                url,
                headless,
                allow_private_network,
            } => {
                // Hub traffic never inherits local cookies, private ports, or a relaxed risk policy.
                let settings = if owner.origin == Origin::Local {
                    Some(self.config.lock().await)
                } else {
                    None
                };
                let config = if let Some(settings) = settings.as_deref() {
                    settings.clone()
                } else {
                    BrowserEngineConfig::default()
                };
                validate_url_with_ports(url, *allow_private_network, &config.allowed_local_ports)
                    .await?;
                let relay = if config.driver == BrowserDriverMode::ExtensionRelay {
                    Some(self.relay(true).await?)
                } else {
                    None
                };
                let permit = self
                    .capacity
                    .clone()
                    .try_acquire_owned()
                    .context("browser session limit reached")?;
                let mut browser = BrowserSession::open_configured(
                    BrowserOptions {
                        headless: *headless,
                        allow_private_network: *allow_private_network,
                        ..Default::default()
                    },
                    config,
                    relay,
                )
                .await?;
                let out = browser
                    .act(BrowserStep::Navigate { url: url.clone() }, true, None)
                    .await?;
                let id = Uuid::new_v4();
                self.insert(
                    id,
                    owner,
                    Tab {
                        browser: Some(browser),
                        last: Instant::now(),
                        request: None,
                        grant: None,
                        _permit: permit,
                    },
                );
                return Ok((id, out, None));
            }
            Op::BrowserSnapshot { session_id, .. }
            | Op::BrowserBatch { session_id, .. }
            | Op::BrowserAct { session_id, .. }
            | Op::BrowserScreenshot { session_id, .. }
            | Op::BrowserClose { session_id } => *session_id,
            _ => bail!("invalid browser request"),
        };
        let slot = self.slot(id)?;
        ensure!(slot.owner == owner, "unknown browser session");
        let mut tab = slot.tab.try_lock().context("browser busy")?;
        ensure!(tab.last.elapsed() < IDLE, "browser session expired");
        if matches!(op, Op::BrowserClose { .. }) {
            self.tabs.lock().unwrap().remove(&id);
            tab.browser.take().context("closed")?.close().await?;
            return Ok((
                id,
                BrowserOutput {
                    text: "closed".into(),
                    ..Default::default()
                },
                None,
            ));
        }
        let permit = tab.grant.take();
        tab.request = None;
        let browser = tab.browser.as_mut().context("closed")?;
        let out = match op {
            Op::BrowserSnapshot { full, .. } => browser.snapshot(full).await?,
            Op::BrowserBatch { steps, full, .. } => browser.batch(&steps, full, permit).await?,
            Op::BrowserAct { step, full, .. } => browser.act(step, full, permit).await?,
            Op::BrowserScreenshot {
                target_ref,
                full_page,
                ..
            } => {
                let mut out = BrowserOutput::default();
                match browser
                    .capture_screenshot(target_ref.as_deref(), full_page)
                    .await
                {
                    Ok(bytes) => out.webp_base64 = Some(STANDARD.encode(bytes)),
                    Err(_) if browser.gate().is_some() => out.gate = browser.gate().cloned(),
                    Err(e) => return Err(e),
                }
                out
            }
            _ => unreachable!(),
        };
        tab.last = Instant::now();
        if let Some(BrowserGate::ApprovalRequired {
            label,
            reason,
            target_ref,
        }) = &out.gate
        {
            tab.request = Some(crate::mobile_pairing::Gate::new(
                id,
                format!("Browser {target_ref}: {label}"),
                reason.clone(),
                vec![
                    PermissionOption {
                        id: "once".into(),
                        label: "Allow once".into(),
                        kind: PermissionKind::AllowOnce,
                    },
                    PermissionOption {
                        id: "deny".into(),
                        label: "Deny".into(),
                        kind: PermissionKind::Deny,
                    },
                ],
            ));
        }
        Ok((id, out, tab.request.as_ref().map(|g| g.event.clone())))
    }
}
impl NodeHandle {
    pub(crate) async fn browser_request(&self, origin: Origin, id: &str, op: Op) -> Result<Op> {
        let manager = &self.0.browsers;
        if matches!(
            op,
            Op::BrowserConfigGet
                | Op::BrowserConfigSet { .. }
                | Op::BrowserRelayToken
                | Op::BrowserRelayRotateToken
                | Op::BrowserRelayExport
                | Op::BrowserRelayLaunch
        ) {
            ensure!(origin == Origin::Local, "browser settings are local only");
            return manager.settings(op).await;
        }
        let local = self.0.bus.scoped(Origin::Local);
        let (thread, request) = match op {
            Op::BotBrowserToolCall {
                ref name,
                ref arguments,
                ..
            } if name == "activate_tool_group" => {
                ensure!(arguments["group"] == "browser", "unknown browser group");
                // The host records this Ack as a successful ToolResult. The
                // next BotTurnStart projects the activated, append-only group.
                return Ok(Op::Ack);
            }
            Op::BotBrowserToolCall {
                thread_id,
                name,
                arguments,
            } => (Some(thread_id), tool_op(&name, arguments)?),
            Op::BrowserDecide {
                session_id,
                request_id,
                allow,
            } => {
                ensure!(origin == Origin::Local, "local operator required");
                let owner = manager.decide(session_id, request_id, allow)?;
                local.emit(
                    id,
                    Op::BotEvent {
                        thread_id: owner.thread.unwrap_or(session_id),
                        event: UnifiedEvent::PermissionResolved {
                            request_id: request_id.to_string(),
                            chosen_option_id: if allow { "once" } else { "deny" }.into(),
                            decided_by: "local".into(),
                        },
                    },
                );
                return Ok(Op::Ack);
            }
            op => (None, op),
        };
        if let Op::BrowserOpen {
            url,
            allow_private_network,
            headless,
        } = &request
            && origin == Origin::Hub
        {
            ensure!(
                !allow_private_network && *headless,
                "remote browsers are headless and public only"
            );
            self.confirm_program("open browser", std::path::Path::new(url))
                .await?;
            self.authorize(origin)?;
        }
        let started = Instant::now();
        let (session_id, output, pending) = manager.run(Owner { origin, thread }, request).await?;
        if origin == Origin::Hub && self.authorize(origin).is_err() {
            manager.clear_shared();
            bail!("browser access revoked")
        }
        if let Some(event) = pending {
            local.emit(
                id,
                Op::BotEvent {
                    thread_id: thread.unwrap_or(session_id),
                    event,
                },
            );
        }
        if output.raw_tokens != 0 {
            let ledger = TokenSavingsLedger::default();
            ledger.record_source(
                "browser_snapshot",
                output.raw_tokens,
                output.emitted_tokens,
                false,
                started.elapsed().as_micros() as u64,
            );
            self.0
                .savings
                .record(Some(thread.unwrap_or(session_id)), ledger.snapshot())
                .await;
        }
        Ok(Op::BrowserSessionOutput { session_id, output })
    }
}
