use crate::{
    App,
    db::now,
    error::*,
    providers,
    relay::{Peer, frame},
    threads,
};
use axum::{extract::ws::Message, http::StatusCode};
use futures_util::StreamExt;
use negiko_llm::{LlmError, LlmRequest, TurnStream, TurnTarget};
use negiko_protocol::{
    CanonicalMessage, ContentBlock, ControlFrame, ControlOp, ProviderProfile, ProviderScope,
    TurnAggregator, UnifiedEvent,
};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, Weak},
};
use tokio::sync::Mutex as AsyncMutex;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Default)]
pub struct Turns {
    active: Mutex<HashMap<(String, Uuid), CancellationToken>>,
    shared: Mutex<HashMap<String, Weak<AsyncMutex<()>>>>,
}

impl Turns {
    // Serialize shared turns per user, not per WebSocket or globally. No SQL
    // transaction stays open across network I/O. Pure BYOK turns skip this lock.
    fn budget(&self, uid: &str) -> Arc<AsyncMutex<()>> {
        let mut locks = self.shared.lock().unwrap();
        locks.retain(|_, v| v.strong_count() > 0);
        if let Some(lock) = locks.get(uid).and_then(Weak::upgrade) {
            return lock;
        }
        let lock = Arc::new(AsyncMutex::new(()));
        locks.insert(uid.into(), Arc::downgrade(&lock));
        lock
    }
}

pub fn cancel(app: &App, peer: &Peer, id: &str, thread: Uuid) {
    if let Some(stop) = app
        .turns
        .active
        .lock()
        .unwrap()
        .get(&(peer.uid.clone(), thread))
    {
        stop.cancel();
        peer.send(frame(id, ControlOp::Ack));
    } else {
        peer.error(id, "turn_not_found");
    }
}

struct Turn {
    peer: Peer,
    id: String,
    thread: Uuid,
    stop: CancellationToken,
}

impl Turn {
    fn event(&self, event: UnifiedEvent) -> Message {
        frame(
            &self.id,
            ControlOp::BotEvent {
                thread_id: self.thread,
                event,
            },
        )
    }
}

pub fn start(app: &App, peer: &Peer, f: ControlFrame) {
    let ControlOp::BotTurnStart { thread_id, .. } = f.payload else {
        return;
    };
    let turn = Turn {
        peer: peer.clone(),
        id: f.id,
        thread: thread_id,
        stop: peer.stop.child_token(),
    };
    let key = (peer.uid.clone(), thread_id);
    {
        let mut active = app.turns.active.lock().unwrap();
        if active.contains_key(&key) {
            return peer.error(&turn.id, "turn_in_progress");
        }
        active.insert(key.clone(), turn.stop.clone());
    }
    let hub = app.clone();
    app.tasks.spawn(async move {
        let result = run(&hub, &turn, f.payload).await;
        hub.turns.active.lock().unwrap().remove(&key);
        match result {
            Ok(Some(message)) => {
                let _ = turn.peer.tx.send(message).await;
            }
            Ok(None) => {} // cancelled
            Err(e) => turn.peer.error(&turn.id, e.1),
        }
    });
}

const UPSTREAM: Error = Error(StatusCode::BAD_GATEWAY, "upstream_error");

fn http_error(
    provider: &ProviderProfile,
    status: StatusCode,
    code: Option<String>,
    detail: String,
) -> ControlOp {
    let mut diagnostic = String::new();
    // Treat the code as untrusted too: only expose short identifiers, not
    // another free-form response body disguised as a shared provider code.
    if let Some(code) = code.filter(|c| {
        (1..=96).contains(&c.len())
            && c.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
    }) {
        diagnostic.push_str(&format!(" ({code})"));
    }
    if provider.scope == ProviderScope::UserPersonal && !detail.trim().is_empty() {
        diagnostic.push_str(": ");
        diagnostic.push_str(detail.trim());
    }
    // Scrub before truncation so the length limit cannot expose a key prefix.
    // Use a one-byte marker that cannot occur in an HTTP header: subsequent
    // replacements must not expand previously redacted strings.
    for secret in provider
        .api_key
        .iter()
        .chain(
            provider
                .key_routes
                .iter()
                .filter_map(|r| r.api_key.as_ref()),
        )
        .chain(provider.extra_headers.values())
    {
        if !secret.is_empty() && diagnostic.contains(secret) {
            diagnostic = diagnostic.replace(secret, "\0");
        }
    }
    let message = format!(
        "upstream HTTP {}{}",
        status.as_u16(),
        diagnostic.replace('\0', "[redacted]")
    );
    ControlOp::Error {
        code: UPSTREAM.1.into(),
        message: message
            .replace(char::is_control, " ")
            .chars()
            .take(512)
            .collect(),
    }
}

struct Budget {
    _guard: tokio::sync::OwnedMutexGuard<()>,
    day: String,
    cap: Option<u32>,
}

const QUOTA: Error = Error(StatusCode::TOO_MANY_REQUESTS, "quota_exceeded");

impl Budget {
    async fn admit(app: &App, uid: &str) -> Result<Self> {
        let guard = app.turns.budget(uid).lock_owned().await;
        // A stream crossing UTC midnight is charged to its admission day.
        let (day, remaining): (String, Option<i64>) = sqlx::query_as(
            "SELECT date('now'), daily_token_quota-coalesce(tokens_used,0)
             FROM users
             LEFT JOIN daily_usage ON user_id=id AND day_utc=date('now')
             WHERE id=?",
        )
        .bind(uid)
        .fetch_one(&app.db)
        .await?;
        let cap = remaining.map(|v| v.clamp(0, u32::MAX as i64) as u32);
        Ok(Self {
            _guard: guard,
            day,
            cap,
        })
    }

    async fn charge(&self, tx: &mut sqlx::SqliteConnection, uid: &str, tokens: u64) -> Result<()> {
        sqlx::query(
            "INSERT INTO daily_usage(user_id, day_utc, tokens_used, requests_used)
             VALUES(?, ?, ?, 1)
             ON CONFLICT(user_id, day_utc) DO UPDATE SET
             tokens_used=tokens_used+excluded.tokens_used, requests_used=requests_used+1",
        )
        .bind(uid)
        .bind(&self.day)
        .bind(i64::try_from(tokens.max(1)).unwrap_or(i64::MAX))
        .execute(tx)
        .await?;
        Ok(())
    }
}

pub fn assist(app: &App, peer: &Peer, f: ControlFrame) {
    let (hub, peer) = (app.clone(), peer.clone());
    app.tasks.spawn(async move {
        let result = tokio::select! {
            _ = peer.stop.cancelled() => return,
            result = run_assist(&hub,&peer.uid,&f.payload) => result,
        };
        match result {
            Ok(op) => peer.send(frame(&f.id, op)),
            Err(e) => peer.error(&f.id, e.1),
        }
    });
}

async fn run_assist(app: &App, uid: &str, op: &ControlOp) -> Result<ControlOp> {
    let ControlOp::AiAssist {
        provider_id,
        input,
        condition,
        ..
    } = op
    else {
        return Err(INVALID);
    };
    let provider = if provider_id == "heuristic" {
        None
    } else {
        Some(providers::resolve(app, uid, provider_id).await?)
    };
    let budget = if provider
        .as_ref()
        .is_some_and(|p| p.scope == ProviderScope::ServerShared)
    {
        let budget = Budget::admit(app, uid).await?;
        if budget.cap == Some(0) {
            return Err(QUOTA);
        }
        Some(budget)
    } else {
        None
    };
    let result = app
        .llm
        .assist(provider.as_ref(), op, budget.as_ref().and_then(|b| b.cap))
        .await;
    if let Some(b) = budget {
        let (tokens, output_len) = match &result {
            Ok(ControlOp::AiAssistResult { usage, text, .. }) => (
                usage.map_or(0, |u| u.input_tokens.saturating_add(u.output_tokens)),
                text.len(),
            ),
            Err(LlmError::InvalidRequest(_)) => return Err(INVALID),
            Err(LlmError::Status { .. }) => return Err(UPSTREAM),
            // A malformed verdict or truncated response can still be billed.
            _ => (0, 0),
        };
        let mut tx = app.db.begin().await?;
        b.charge(
            &mut tx,
            uid,
            if tokens == 0 {
                (input.len() + condition.as_ref().map_or(0, String::len) + output_len).div_ceil(4)
                    as u64
            } else {
                tokens
            },
        )
        .await?;
        tx.commit().await?;
    }
    result.map_err(|e| match e {
        LlmError::InvalidRequest(_) => INVALID,
        _ => UPSTREAM,
    })
}

async fn run(app: &App, turn: &Turn, payload: ControlOp) -> Result<Option<Message>> {
    let ControlOp::BotTurnStart {
        provider_id,
        model,
        messages,
        max_output_tokens: limit,
        parse_think_tags,
        tools,
        system_prompt,
        temperature,
        reasoning_effort,
        thinking_budget_tokens,
        ..
    } = payload
    else {
        return Err(INVALID);
    };
    let uid = &turn.peer.uid;
    if messages.is_empty() || model.fallback_targets.len() > 16 {
        return Err(INVALID);
    }
    let mut candidates = Vec::new();
    for (id, name) in std::iter::once((&provider_id, &model.model)).chain(
        model
            .fallback_targets
            .iter()
            .map(|t| (&t.provider_id, &t.model)),
    ) {
        let provider = match providers::resolve(app, uid, id).await {
            Ok(p) => p,
            Err(e) if e.0 == StatusCode::FORBIDDEN && !candidates.is_empty() => continue,
            Err(e) => return Err(e),
        };
        if !provider.disabled
            && !provider.models.is_empty()
            && !provider.models.iter().any(|m| m.id == *name)
        {
            if candidates.is_empty() {
                return Err(INVALID);
            }
            continue;
        }
        candidates.push((provider, name));
    }
    let mut budget = if candidates
        .iter()
        .any(|(p, _)| !p.disabled && p.scope == ProviderScope::ServerShared)
    {
        let budget = tokio::select! {
            _ = turn.stop.cancelled() => return Ok(None),
            b = Budget::admit(app,uid) => b?,
        };
        if budget.cap == Some(0) {
            candidates.retain(|(p, _)| p.scope != ProviderScope::ServerShared);
            if candidates.is_empty() {
                return Err(QUOTA);
            }
        }
        Some(budget)
    } else {
        None
    };
    let targets: Vec<_> = candidates
        .iter()
        .map(|(provider, name)| TurnTarget {
            provider,
            model: name,
            cap: if provider.scope == ProviderScope::ServerShared {
                budget.as_ref().and_then(|b| b.cap)
            } else {
                None
            },
        })
        .collect();
    let (primary, fallbacks) = targets.split_first().ok_or(INVALID)?;
    let title = threads::initial_title(&messages);
    let mut thread = threads::load(app, uid, turn.thread, Some(&title)).await?;
    let from = thread.messages.len();
    // Accept either an incremental prompt or a client replaying the history.
    // Existing UUIDs always refer to the server's canonical copy.
    let mut known: HashSet<_> = thread.messages.iter().map(|m| m.id).collect();
    thread
        .messages
        .extend(messages.into_iter().filter(|m| known.insert(m.id)));
    if thread.messages.len() == from {
        return Err(INVALID);
    }
    // Persist the original conversation, never the provider projection.
    let mut projected = thread.clone();
    let mut savings = negiko_toksave::project_observations(&mut projected.messages);
    let (tools, schema_saved) = negiko_toksave::project_tools(tools, &projected.messages);
    savings.lazy_schema_saved_tokens = schema_saved;
    let mut request = LlmRequest::new(primary.model, &projected);
    if primary.provider.provider_id == provider_id && primary.model == model.model {
        request.previous_response_id = model.previous_response_id.as_deref();
    }
    request.max_output_tokens = limit;
    request.parse_think_tags = parse_think_tags;
    request.tools = tools.into_iter().map(Into::into).collect();
    request.system_prompt = system_prompt;
    request.temperature = temperature;
    request.reasoning_effort = reasoning_effort;
    request.thinking_budget_tokens = thinking_budget_tokens;
    let (selected, response) = tokio::select! {
        biased;
        _ = turn.stop.cancelled() => return Ok(None),
        response = app.llm.stream_turn_with_fallbacks(&request,*primary,fallbacks) => response,
    };
    let (provider, model) = (selected.provider, selected.model);
    if provider.scope != ProviderScope::ServerShared {
        budget = None;
    }
    let stream = match response {
        Ok(stream) => stream,
        Err(LlmError::Status {
            status,
            code,
            message,
        }) => {
            let error = http_error(provider, status, code, message);
            return Ok(Some(frame(&turn.id, error)));
        }
        Err(_) => return Err(UPSTREAM),
    };
    // A transient instruction is billed input even though it is never persisted.
    let mut estimate = estimate_tokens(&projected.messages)
        + request
            .system_prompt
            .as_ref()
            .map_or(0, |p| p.len().div_ceil(4) as u64);
    let mut result = stream_events(turn, stream, model, &mut estimate).await;
    if let Ok(Some((_, UnifiedEvent::TurnCompleted { usage: Some(u), .. }))) = &mut result {
        u.saved_input_tokens = savings.total_saved_tokens();
    }
    let mut tx = app.db.begin().await?;
    if let Some(budget) = &budget {
        let tokens = match &result {
            Ok(Some((_, UnifiedEvent::TurnCompleted { usage: Some(u), .. }))) => {
                u.input_tokens.saturating_add(u.output_tokens)
            }
            _ => 0,
        };
        // Some compatible providers omit usage. Charge an estimate in that
        // case and on partial streams so cancelling isn't a quota bypass.
        let tokens = if tokens == 0 { estimate.max(1) } else { tokens };
        budget.charge(&mut tx, uid, tokens).await?;
    }
    if let Ok(Some((assistant, event))) = result {
        thread.messages.push(assistant);
        let saved =
            threads::save(&mut tx, uid, &thread, from, &provider.provider_id, model).await?;
        tx.commit().await?;
        if !saved {
            return Err(MISSING);
        }
        // Completion is the client's read-after-write barrier.
        return Ok(Some(turn.event(event)));
    }
    tx.commit().await?;
    result.map(|_| None)
}

fn estimate_tokens(messages: &[CanonicalMessage]) -> u64 {
    messages
        .iter()
        .flat_map(|m| &m.blocks)
        .map(|block| match block {
            ContentBlock::Text { text } | ContentBlock::Thinking { text, .. } => text.len(),
            ContentBlock::ToolUse { input_json, .. } => input_json.len(),
            ContentBlock::ToolResult { content, .. } => content.len(),
            ContentBlock::Image { .. } => 4096,
        })
        .sum::<usize>()
        .div_ceil(4) as u64
}

async fn stream_events(
    turn: &Turn,
    mut stream: TurnStream,
    model: &str,
    estimate: &mut u64,
) -> Result<Option<(CanonicalMessage, UnifiedEvent)>> {
    let mut aggregator = TurnAggregator::new(now(), Some(model.into()));
    let mut bytes = 0;
    loop {
        let event = tokio::select! {
            biased;
            _ = turn.stop.cancelled() => return Ok(None),
            next = stream.next() => next.ok_or(UPSTREAM)?.map_err(|_| UPSTREAM)?,
        };
        match &event {
            // Providers can echo credentials in diagnostic bodies.
            UnifiedEvent::Error { .. } => {
                turn.peer.send(turn.event(UnifiedEvent::Error {
                    code: "upstream_error".into(),
                    message: "Provider stream failed".into(),
                }));
                return Ok(None);
            }
            UnifiedEvent::TextDelta { text } | UnifiedEvent::ThinkingDelta { text, .. } => {
                bytes += text.len()
            }
            UnifiedEvent::ToolCallArgsDelta { args_chunk, .. } => bytes += args_chunk.len(),
            _ => {}
        }
        *estimate += (bytes / 4) as u64;
        bytes %= 4;
        aggregator.push(&event).map_err(|_| UPSTREAM)?;
        if matches!(event, UnifiedEvent::TurnCompleted { .. }) {
            return Ok(Some((aggregator.finish().map_err(|_| UPSTREAM)?, event)));
        }
        tokio::select! {
            _ = turn.stop.cancelled() => return Ok(None),
            sent = turn.peer.tx.send(turn.event(event)) => if sent.is_err() { return Ok(None); },
        }
    }
}
