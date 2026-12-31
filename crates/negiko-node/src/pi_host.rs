//! First-class `pi --mode rpc` subprocess host.
//! Uses strict LF (`\n`) JSONL framing (never splitting on Unicode U+2028/U+2029),
//! continuously drains both stdout and stderr, and maps Pi's RPC commands,
//! streaming events, file diffs, and extension UI dialogs onto `UnifiedEvent`.
use crate::{
    cli_host::{Action, Control, Host},
    config::AgentConfig,
    pi_tools::Tools,
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use negiko_protocol::{
    CliChoice, ContentBlock, PermissionKind as Kind, PermissionOption, PromptDelivery,
    SlashCommand, TokenUsage, UnifiedEvent as Event,
};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::HashMap,
    path::{Component, Path},
    process::Stdio,
    rc::Rc,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    sync::{mpsc, oneshot},
};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(25);
const SHUTDOWN_WAIT: Duration = Duration::from_secs(2);
const STDERR_CAP: usize = 4096;

fn validate_resume(value: &str) -> Result<&str> {
    let trimmed = value.trim();
    ensure!(
        !trimmed.is_empty()
            && !trimmed.starts_with('-')
            && !trimmed.contains(['\0', '\r', '\n'])
            && !Path::new(trimmed)
                .components()
                .any(|c| matches!(c, Component::ParentDir)),
        "invalid pi resume session"
    );
    Ok(trimmed)
}

struct FinishTurn {
    usage: Option<TokenUsage>,
    stop_reason: String,
    error: Option<String>,
}

enum Pending {
    Init(oneshot::Sender<Result<Value>>),
    Prompt {
        frame_id: String,
        delivery: PromptDelivery,
    },
    SetModel {
        frame_id: String,
    },
    SetThinking {
        frame_id: String,
        level: String,
    },
    Compact {
        frame_id: String,
    },
    RefreshStats {
        finish_turn: Option<FinishTurn>,
    },
    RefreshThinkingLevels {
        force_publish: bool,
    },
    Ignore,
}

struct PiDriver {
    host: Rc<Host>,
    tx_in: Option<mpsc::Sender<Vec<u8>>>,
    next_id: u64,
    pending: HashMap<String, Pending>,
    tools: Tools,
    active_run: bool,
    saw_agent_start: bool,
    turn_usage: TokenUsage,
    has_usage: bool,
    last_stop_reason: Option<String>,
    last_error: Option<String>,
}

impl PiDriver {
    fn new(host: Rc<Host>, tx_in: mpsc::Sender<Vec<u8>>) -> Self {
        Self {
            host,
            tx_in: Some(tx_in),
            next_id: 0,
            pending: HashMap::new(),
            tools: Tools::default(),
            active_run: false,
            saw_agent_start: false,
            turn_usage: TokenUsage::default(),
            has_usage: false,
            last_stop_reason: None,
            last_error: None,
        }
    }

    fn send_raw(&self, value: &Value) -> Result<()> {
        let tx = self.tx_in.as_ref().context("pi stdin closed")?;
        let mut bytes = serde_json::to_vec(value)?;
        bytes.push(b'\n');
        tx.try_send(bytes)
            .map_err(|_| anyhow!("pi stdin queue full or closed"))
    }

    fn send_cmd(&mut self, mut cmd: Value, kind: Pending) -> Result<String> {
        self.next_id += 1;
        let id = format!("negiko-{}", self.next_id);
        cmd["id"] = Value::String(id.clone());
        self.pending.insert(id.clone(), kind);
        if let Err(err) = self.send_raw(&cmd) {
            self.pending.remove(&id);
            return Err(err);
        }
        Ok(id)
    }

    async fn call_init(
        &mut self,
        rx_out: &mut mpsc::Receiver<Result<Value>>,
        cmd: Value,
    ) -> Result<Value> {
        let (tx, mut rx) = oneshot::channel();
        self.send_cmd(cmd, Pending::Init(tx))?;
        loop {
            tokio::select! {
                res = &mut rx => return res.context("pi startup cancelled")?,
                msg = rx_out.recv() => match msg {
                    Some(Ok(record)) => self.handle_record(record),
                    Some(Err(err)) => return Err(err),
                    None => bail!("pi exited during initialization"),
                }
            }
        }
    }

    fn apply_state(&self, data: &Value) {
        let mut state = self.host.state.borrow_mut();
        if let Some(session) = data["sessionFile"]
            .as_str()
            .or_else(|| data["sessionId"].as_str())
            .filter(|s| !s.is_empty())
        {
            state.external_session_id = Some(session.to_owned());
        }
        if let Some(level) = data["thinkingLevel"].as_str() {
            state.thinking_level = Some(level.to_owned());
        }
        if let Some(model) = data.get("model").filter(|m| m.is_object()) {
            apply_model_obj(&mut state, model);
        }
    }

    fn apply_models(&self, data: &Value) {
        let Some(models) = data["models"].as_array() else {
            return;
        };
        let choices = models
            .iter()
            .filter_map(|m| {
                let id = m["id"].as_str()?.to_owned();
                let name = m["name"].as_str().unwrap_or(&id).to_owned();
                let provider = m["provider"].as_str().map(str::to_owned);
                Some(CliChoice {
                    id,
                    name,
                    description: None,
                    group: provider.clone(),
                    provider,
                })
            })
            .collect();
        self.host.state.borrow_mut().available_models = choices;
    }

    fn apply_thinking_levels(&self, data: &Value) {
        let Some(levels) = data["levels"].as_array() else {
            return;
        };
        self.host.state.borrow_mut().available_thinking_levels = levels
            .iter()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect();
    }

    fn apply_commands(&self, data: &Value) {
        let Some(commands) = data["commands"].as_array() else {
            return;
        };
        self.host.state.borrow_mut().slash_commands = commands
            .iter()
            .filter_map(|c| {
                let name = c["name"].as_str()?.to_owned();
                let description = c["description"].as_str().unwrap_or_default().to_owned();
                Some(SlashCommand {
                    name,
                    description,
                    input_hint: None,
                })
            })
            .collect();
    }

    fn apply_stats(&self, data: &Value) {
        let mut state = self.host.state.borrow_mut();
        if state.external_session_id.is_none()
            && let Some(session) = data["sessionFile"]
                .as_str()
                .or_else(|| data["sessionId"].as_str())
                .filter(|s| !s.is_empty())
        {
            state.external_session_id = Some(session.to_owned());
        }
        if let Some(cost) = data["cost"].as_f64() {
            state.cost_usd = Some(cost);
        }
        if let Some(cu) = data.get("contextUsage").filter(|v| v.is_object()) {
            state.context_tokens = cu["tokens"].as_u64();
            if let Some(window) = cu["contextWindow"].as_u64() {
                state.context_window = Some(window);
            }
            state.context_percent = cu["percent"].as_f64();
        }
    }

    fn emit_finish(&self, finish: FinishTurn) {
        if let Some(message) = finish.error {
            self.host.event(Event::Error {
                code: "pi".into(),
                message,
            });
        } else {
            self.host.event(Event::TurnCompleted {
                response_id: None,
                usage: finish.usage,
                stop_reason: finish.stop_reason,
            });
        }
    }

    fn flush_pending_turns(&mut self) {
        let mut finishes = Vec::new();
        for kind in self.pending.values_mut() {
            if let Pending::RefreshStats { finish_turn } = kind
                && let Some(finish) = finish_turn.take()
            {
                finishes.push(finish);
            }
        }
        for finish in finishes {
            self.emit_finish(finish);
        }
    }

    fn handle_record(&mut self, record: Value) {
        match record["type"].as_str() {
            Some("response") => self.handle_response(record),
            Some("extension_ui_request") => self.handle_extension_ui(record),
            Some("agent_start") => {
                self.saw_agent_start = true;
                if !self.active_run {
                    self.begin_run();
                }
            }
            Some("message_update") => {
                let update = &record["assistantMessageEvent"];
                match update["type"].as_str() {
                    Some("text_delta") => {
                        if let Some(delta) = update["delta"].as_str().filter(|s| !s.is_empty()) {
                            self.host.event(Event::TextDelta { text: delta.into() });
                        }
                    }
                    Some("thinking_delta") => {
                        if let Some(delta) = update["delta"].as_str().filter(|s| !s.is_empty()) {
                            self.host.event(Event::ThinkingDelta {
                                text: delta.into(),
                                signature_delta: None,
                            });
                        }
                    }
                    Some("toolcall_start" | "toolcall_delta" | "toolcall_end") => {
                        self.tools.delta(&self.host, update);
                    }
                    Some("error") => {
                        if let Some(msg) = update["error"]["errorMessage"]
                            .as_str()
                            .or_else(|| update["reason"].as_str())
                        {
                            self.last_error = Some(msg.to_owned());
                        }
                    }
                    _ => {}
                }
            }
            Some("message_end") => {
                let msg = &record["message"];
                if msg["role"].as_str() == Some("assistant") {
                    if let Some(usage) = msg.get("usage").filter(|u| u.is_object()) {
                        self.turn_usage.input_tokens += usage["input"].as_u64().unwrap_or(0);
                        self.turn_usage.output_tokens += usage["output"].as_u64().unwrap_or(0);
                        self.turn_usage.cache_read_input_tokens +=
                            usage["cacheRead"].as_u64().unwrap_or(0);
                        self.turn_usage.cache_creation_input_tokens +=
                            usage["cacheWrite"].as_u64().unwrap_or(0);
                        self.has_usage = true;
                    }
                    if let Some(reason) = msg["stopReason"].as_str() {
                        self.last_stop_reason = Some(reason.to_owned());
                        if reason == "error" {
                            self.last_error = msg["errorMessage"]
                                .as_str()
                                .map(str::to_owned)
                                .or_else(|| Some("assistant error".into()));
                        }
                    }
                }
            }
            Some("tool_execution_start" | "tool_execution_update" | "tool_execution_end") => {
                self.tools.execution(&self.host, &record);
            }
            Some("thinking_level_changed") => {
                if let Some(level) = record["level"].as_str() {
                    self.host.state.borrow_mut().thinking_level = Some(level.to_owned());
                    self.host.publish();
                }
            }
            Some("compaction_end") => {
                if record["aborted"] != true && record["errorMessage"].is_null() {
                    let _ = self.send_cmd(
                        json!({"type": "get_session_stats"}),
                        Pending::RefreshStats { finish_turn: None },
                    );
                }
            }
            Some("agent_settled") => {
                self.host.clear_requests();
                if self.active_run {
                    self.active_run = false;
                    self.saw_agent_start = false;
                    let aborted = record["aborted"].as_bool().unwrap_or(false);
                    let usage = self.has_usage.then_some(self.turn_usage);
                    let stop_reason = if aborted {
                        "cancelled".to_owned()
                    } else {
                        map_stop_reason(self.last_stop_reason.as_deref())
                    };
                    let error = if !aborted && self.last_stop_reason.as_deref() == Some("error") {
                        self.last_error.take()
                    } else {
                        None
                    };
                    let finish = FinishTurn {
                        usage,
                        stop_reason,
                        error,
                    };
                    if self
                        .send_cmd(
                            json!({"type": "get_session_stats"}),
                            Pending::RefreshStats {
                                finish_turn: Some(finish),
                            },
                        )
                        .is_err()
                    {
                        self.host.event(Event::TurnCompleted {
                            response_id: None,
                            usage: self.has_usage.then_some(self.turn_usage),
                            stop_reason: if aborted {
                                "cancelled".into()
                            } else {
                                map_stop_reason(self.last_stop_reason.as_deref())
                            },
                        });
                    }
                }
            }
            _ => {}
        }
    }

    fn handle_response(&mut self, record: Value) {
        let Some(id) = record["id"].as_str() else {
            return;
        };
        let Some(pending) = self.pending.remove(id) else {
            return;
        };
        let ok = record["success"].as_bool().unwrap_or(false);
        let error_msg = record["error"]
            .as_str()
            .unwrap_or("pi RPC command failed")
            .to_owned();
        let data = record.get("data").cloned().unwrap_or(Value::Null);
        match pending {
            Pending::Init(tx) => {
                let _ = tx.send(if ok {
                    Ok(data)
                } else {
                    Err(anyhow!(error_msg))
                });
            }
            Pending::Prompt { frame_id, delivery } => {
                if !ok {
                    if delivery == PromptDelivery::Immediate && self.active_run {
                        self.active_run = false;
                        self.saw_agent_start = false;
                        self.host.event(Event::Error {
                            code: "pi".into(),
                            message: error_msg,
                        });
                    } else {
                        self.host.reject(&frame_id, error_msg);
                    }
                } else if delivery == PromptDelivery::Immediate
                    && data["disposition"].as_str() == Some("handled")
                    && self.active_run
                    && !self.saw_agent_start
                {
                    self.active_run = false;
                    let finish = FinishTurn {
                        usage: None,
                        stop_reason: "handled".into(),
                        error: None,
                    };
                    if self
                        .send_cmd(
                            json!({"type": "get_session_stats"}),
                            Pending::RefreshStats {
                                finish_turn: Some(finish),
                            },
                        )
                        .is_err()
                    {
                        self.host.event(Event::TurnCompleted {
                            response_id: None,
                            usage: None,
                            stop_reason: "handled".into(),
                        });
                    }
                }
            }
            Pending::SetModel { frame_id } => {
                if ok {
                    if data.is_object() {
                        apply_model_obj(&mut self.host.state.borrow_mut(), &data);
                    }
                    if self
                        .send_cmd(
                            json!({"type": "get_available_thinking_levels"}),
                            Pending::RefreshThinkingLevels {
                                force_publish: true,
                            },
                        )
                        .is_err()
                    {
                        self.host.publish();
                    }
                } else {
                    self.host.reject(&frame_id, error_msg);
                }
            }
            Pending::SetThinking { frame_id, level } => {
                if ok {
                    self.host.state.borrow_mut().thinking_level = Some(level);
                    self.host.publish();
                } else {
                    self.host.reject(&frame_id, error_msg);
                }
            }
            Pending::Compact { frame_id } => {
                if ok {
                    let _ = self.send_cmd(
                        json!({"type": "get_session_stats"}),
                        Pending::RefreshStats { finish_turn: None },
                    );
                } else {
                    self.host.reject(&frame_id, error_msg);
                }
            }
            Pending::RefreshStats { finish_turn } => {
                if ok {
                    self.apply_stats(&data);
                    self.host.publish();
                }
                if let Some(finish) = finish_turn {
                    self.emit_finish(finish);
                }
            }
            Pending::RefreshThinkingLevels { force_publish } => {
                if ok {
                    self.apply_thinking_levels(&data);
                    self.host.publish();
                } else if force_publish {
                    self.host.publish();
                }
            }
            Pending::Ignore => {}
        }
    }

    fn handle_extension_ui(&self, record: Value) {
        let Some(req_id) = record["id"].as_str().map(str::to_owned) else {
            return;
        };
        let Some(method) = record["method"].as_str() else {
            return;
        };
        let Some(tx_in) = self.tx_in.clone() else {
            return;
        };
        match method {
            "confirm" => {
                let title = record["title"]
                    .as_str()
                    .unwrap_or("Confirm action")
                    .to_owned();
                let detail = record["message"].as_str().unwrap_or_default().to_owned();
                let options = vec![
                    PermissionOption {
                        id: "confirm".into(),
                        label: "Confirm".into(),
                        kind: Kind::AllowOnce,
                    },
                    PermissionOption {
                        id: "deny".into(),
                        label: "Cancel".into(),
                        kind: Kind::Deny,
                    },
                ];
                let host = self.host.clone();
                tokio::task::spawn_local(async move {
                    let reply = match host
                        .ask(format!("pi-confirm:{req_id}"), title, detail, options)
                        .await
                    {
                        Ok(choice) => json!({
                            "type": "extension_ui_response",
                            "id": req_id,
                            "confirmed": choice.kind != Kind::Deny,
                        }),
                        Err(_) => json!({
                            "type": "extension_ui_response",
                            "id": req_id,
                            "cancelled": true,
                        }),
                    };
                    if let Ok(mut bytes) = serde_json::to_vec(&reply) {
                        bytes.push(b'\n');
                        let _ = tx_in.send(bytes).await;
                    }
                });
            }
            "select" => {
                let title = record["title"]
                    .as_str()
                    .unwrap_or("Select option")
                    .to_owned();
                let detail = record["message"].as_str().unwrap_or_default().to_owned();
                let options: Vec<PermissionOption> = record["options"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str())
                    .map(|opt| {
                        let lower = opt.to_ascii_lowercase();
                        let kind = if matches!(
                            lower.as_str(),
                            "deny" | "block" | "reject" | "cancel" | "no"
                        ) {
                            Kind::Deny
                        } else {
                            Kind::AllowOnce
                        };
                        PermissionOption {
                            id: opt.to_owned(),
                            label: opt.to_owned(),
                            kind,
                        }
                    })
                    .collect();
                if options.is_empty() {
                    let _ = self.send_raw(&json!({
                        "type": "extension_ui_response",
                        "id": req_id,
                        "cancelled": true,
                    }));
                    return;
                }
                let host = self.host.clone();
                tokio::task::spawn_local(async move {
                    let reply = match host
                        .ask(format!("pi-select:{req_id}"), title, detail, options)
                        .await
                    {
                        Ok(choice) => json!({
                            "type": "extension_ui_response",
                            "id": req_id,
                            "value": choice.id,
                        }),
                        Err(_) => json!({
                            "type": "extension_ui_response",
                            "id": req_id,
                            "cancelled": true,
                        }),
                    };
                    if let Ok(mut bytes) = serde_json::to_vec(&reply) {
                        bytes.push(b'\n');
                        let _ = tx_in.send(bytes).await;
                    }
                });
            }
            "input" | "editor" => {
                let _ = self.send_raw(&json!({
                    "type": "extension_ui_response",
                    "id": req_id,
                    "cancelled": true,
                }));
            }
            // Fire-and-forget notifications (notify, setStatus, setWidget, setTitle, set_editor_text)
            _ => {}
        }
    }

    fn begin_run(&mut self) {
        self.flush_pending_turns();
        self.active_run = true;
        self.saw_agent_start = false;
        self.turn_usage = TokenUsage::default();
        self.has_usage = false;
        self.last_stop_reason = None;
        self.last_error = None;
        self.host.start_turn();
    }

    fn handle_prompt(
        &mut self,
        frame_id: String,
        blocks: Vec<ContentBlock>,
        delivery: PromptDelivery,
    ) {
        let mut text_parts = Vec::new();
        let mut images = Vec::new();
        for block in blocks {
            match block {
                ContentBlock::Text { text } => text_parts.push(text),
                ContentBlock::Image {
                    mime_type,
                    data_base64,
                } => {
                    images.push(json!({
                        "type": "image",
                        "data": data_base64,
                        "mimeType": mime_type,
                    }));
                }
                _ => {}
            }
        }
        let message = text_parts.join("\n");
        let is_extension_cmd = message.trim_start().starts_with('/');

        let (cmd_type, effective_delivery) = if !self.active_run {
            *self.host.id.borrow_mut() = frame_id.clone();
            self.begin_run();
            ("prompt", PromptDelivery::Immediate)
        } else {
            match delivery {
                PromptDelivery::Immediate if is_extension_cmd => ("prompt", PromptDelivery::Steer),
                PromptDelivery::Immediate => {
                    self.host
                        .reject(&frame_id, "prompt already running (use steer or follow_up)");
                    return;
                }
                PromptDelivery::Steer => ("steer", PromptDelivery::Steer),
                PromptDelivery::FollowUp => ("follow_up", PromptDelivery::FollowUp),
            }
        };

        let mut payload = json!({
            "type": cmd_type,
            "message": message,
        });
        if !images.is_empty() {
            payload["images"] = Value::Array(images);
        }
        if let Err(err) = self.send_cmd(
            payload,
            Pending::Prompt {
                frame_id: frame_id.clone(),
                delivery: effective_delivery,
            },
        ) {
            if effective_delivery == PromptDelivery::Immediate && self.active_run {
                self.active_run = false;
                self.host.event(Event::Error {
                    code: "pi".into(),
                    message: err.to_string(),
                });
            } else {
                self.host.reject(&frame_id, err);
            }
        }
    }

    fn handle_control(&mut self, frame_id: String, control: Control) {
        *self.host.id.borrow_mut() = frame_id.clone();
        match control {
            Control::Model(model_id, provider) => {
                let (resolved_provider, resolved_model) = {
                    let state = self.host.state.borrow();
                    if let Some(p) = provider {
                        (Some(p), model_id)
                    } else if let Some(found) =
                        state.available_models.iter().find(|m| m.id == model_id)
                    {
                        (
                            found
                                .provider
                                .clone()
                                .or_else(|| state.current_provider.clone()),
                            model_id,
                        )
                    } else if let Some((p, m)) = model_id.split_once('/') {
                        (Some(p.to_owned()), m.to_owned())
                    } else {
                        (state.current_provider.clone(), model_id)
                    }
                };
                let Some(provider) = resolved_provider else {
                    self.host
                        .reject(&frame_id, "missing provider for pi model selection");
                    return;
                };
                if let Err(err) = self.send_cmd(
                    json!({
                        "type": "set_model",
                        "provider": provider,
                        "modelId": resolved_model,
                    }),
                    Pending::SetModel {
                        frame_id: frame_id.clone(),
                    },
                ) {
                    self.host.reject(&frame_id, err);
                }
            }
            Control::Thinking(level) => {
                if let Err(err) = self.send_cmd(
                    json!({
                        "type": "set_thinking_level",
                        "level": level,
                    }),
                    Pending::SetThinking {
                        frame_id: frame_id.clone(),
                        level,
                    },
                ) {
                    self.host.reject(&frame_id, err);
                }
            }
            Control::Compact(instructions) => {
                let mut cmd = json!({ "type": "compact" });
                if let Some(instr) = instructions.filter(|s| !s.trim().is_empty()) {
                    cmd["customInstructions"] = Value::String(instr);
                }
                if let Err(err) = self.send_cmd(
                    cmd,
                    Pending::Compact {
                        frame_id: frame_id.clone(),
                    },
                ) {
                    self.host.reject(&frame_id, err);
                }
            }
            Control::Config(key, value) => match key.as_str() {
                "model" => self.handle_control(frame_id, Control::Model(value, None)),
                "thinking" | "thinking_level" | "thought_level" | "reasoning_effort" | "effort" => {
                    self.handle_control(frame_id, Control::Thinking(value));
                }
                _ => self.host.reject(
                    &frame_id,
                    format!("pi driver does not support config option {key}"),
                ),
            },
            Control::Mode(_) => {
                self.host
                    .reject(&frame_id, "pi driver does not support session modes");
            }
        }
    }

    fn handle_cancel(&mut self) {
        self.host.clear_requests();
        let _ = self.send_cmd(json!({"type": "clear_queue"}), Pending::Ignore);
        let _ = self.send_cmd(json!({"type": "abort"}), Pending::Ignore);
    }
}

fn apply_model_obj(state: &mut negiko_protocol::CliSessionState, model: &Value) {
    if let Some(id) = model["id"].as_str() {
        state.current_model = Some(id.to_owned());
    }
    if let Some(provider) = model["provider"].as_str() {
        state.current_provider = Some(provider.to_owned());
    }
    if let Some(window) = model["contextWindow"].as_u64() {
        state.context_window = Some(window);
    }
}

fn map_stop_reason(reason: Option<&str>) -> String {
    match reason {
        Some("stop") | None => "end_turn".into(),
        Some("length") => "max_tokens".into(),
        Some("aborted") => "cancelled".into(),
        Some(other) => other.to_owned(),
    }
}

pub(super) async fn run(
    host: Rc<Host>,
    mut cfg: AgentConfig,
    mut actions: mpsc::Receiver<Action>,
) -> Result<()> {
    if let Some(resume) = &host.resume {
        let valid = validate_resume(resume)?;
        cfg.args.push("--session".into());
        cfg.args.push(valid.to_owned());
    }
    let mut cmd = host.command(cfg)?;
    cmd.stderr(Stdio::piped());
    let mut child = cmd.spawn().context("failed to spawn pi agent")?;
    let mut stdin = child.stdin.take().context("missing pi stdin")?;
    let stdout = child.stdout.take().context("missing pi stdout")?;
    let mut stderr = child.stderr.take().context("missing pi stderr")?;

    // Drain stderr continuously without ever parsing it as protocol JSON.
    let stderr_tail = Rc::new(RefCell::new(String::new()));
    let stderr_buf = stderr_tail.clone();
    tokio::task::spawn_local(async move {
        let mut chunk = [0u8; 4096];
        while let Ok(n) = stderr.read(&mut chunk).await {
            if n == 0 {
                break;
            }
            let text = String::from_utf8_lossy(&chunk[..n]);
            let mut tail = stderr_buf.borrow_mut();
            tail.push_str(&text);
            if tail.len() > STDERR_CAP {
                let start = tail.ceil_char_boundary(tail.len() - STDERR_CAP);
                tail.drain(..start);
            }
        }
    });

    // Dedicated stdin writer so writes respect backpressure without stalling stdout reads.
    let (tx_in, mut rx_in) = mpsc::channel::<Vec<u8>>(64);
    tokio::task::spawn_local(async move {
        while let Some(bytes) = rx_in.recv().await {
            if stdin.write_all(&bytes).await.is_err() || stdin.flush().await.is_err() {
                break;
            }
        }
        // Dropping `stdin` closes the child's stdin EOF for orderly shutdown.
    });

    // Strict LF (`\n`) JSONL reader — never splits on U+2028 or U+2029.
    let (tx_out, mut rx_out) = mpsc::channel::<Result<Value>>(256);
    tokio::task::spawn_local(async move {
        let mut reader = BufReader::new(stdout);
        let mut buf = Vec::with_capacity(4096);
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf).await {
                Ok(0) => break,
                Ok(_) => {
                    if buf.last() == Some(&b'\n') {
                        buf.pop();
                    }
                    if buf.last() == Some(&b'\r') {
                        buf.pop();
                    }
                    if buf.iter().all(|b| b.is_ascii_whitespace()) {
                        continue;
                    }
                    let parsed = serde_json::from_slice::<Value>(&buf)
                        .context("invalid JSONL record from pi stdout");
                    if tx_out.send(parsed).await.is_err() {
                        break;
                    }
                }
                Err(err) => {
                    let _ = tx_out.send(Err(err.into())).await;
                    break;
                }
            }
        }
    });

    let mut driver = PiDriver::new(host.clone(), tx_in);
    let init_result = tokio::time::timeout(STARTUP_TIMEOUT, async {
        let state = driver
            .call_init(&mut rx_out, json!({"type": "get_state"}))
            .await?;
        driver.apply_state(&state);
        if let Ok(models) = driver
            .call_init(&mut rx_out, json!({"type": "get_available_models"}))
            .await
        {
            driver.apply_models(&models);
        }
        if let Ok(levels) = driver
            .call_init(
                &mut rx_out,
                json!({"type": "get_available_thinking_levels"}),
            )
            .await
        {
            driver.apply_thinking_levels(&levels);
        }
        if let Ok(commands) = driver
            .call_init(&mut rx_out, json!({"type": "get_commands"}))
            .await
        {
            driver.apply_commands(&commands);
        }
        if let Ok(stats) = driver
            .call_init(&mut rx_out, json!({"type": "get_session_stats"}))
            .await
        {
            driver.apply_stats(&stats);
        }
        if host.resume.is_some() {
            let _ = driver
                .call_init(&mut rx_out, json!({"type": "get_messages"}))
                .await;
        }
        Ok::<(), anyhow::Error>(())
    })
    .await;

    match init_result {
        Ok(Ok(())) => {}
        Ok(Err(err)) => {
            let diag = stderr_tail.borrow().trim().to_owned();
            if diag.is_empty() {
                return Err(err);
            }
            return Err(err.context(format!("pi stderr: {diag}")));
        }
        Err(_) => {
            let diag = stderr_tail.borrow().trim().to_owned();
            if diag.is_empty() {
                bail!("pi RPC initialization timed out");
            }
            bail!("pi RPC initialization timed out (stderr: {diag})");
        }
    }

    host.initialized()?;

    let mut run_error: Option<anyhow::Error> = None;
    loop {
        tokio::select! {
            msg = rx_out.recv() => match msg {
                Some(Ok(record)) => driver.handle_record(record),
                Some(Err(err)) => {
                    run_error = Some(err);
                    break;
                }
                None => break,
            },
            action = actions.recv() => match action {
                None => break,
                Some(Action::Prompt(id, blocks, delivery)) => driver.handle_prompt(id, blocks, delivery),
                Some(Action::Control(id, control)) => driver.handle_control(id, control),
                Some(Action::Cancel) => driver.handle_cancel(),
            }
        }
    }

    driver.flush_pending_turns();
    host.clear_requests();
    // Close stdin EOF for orderly shutdown, then SIGTERM if still alive.
    driver.tx_in.take();
    let drain = async { while rx_out.recv().await.is_some() {} };
    let wait_exit = async {
        if tokio::time::timeout(SHUTDOWN_WAIT, child.wait())
            .await
            .is_err()
        {
            #[cfg(unix)]
            if let Some(pid) = child
                .id()
                .and_then(|raw| rustix::process::Pid::from_raw(raw as i32))
            {
                let _ = rustix::process::kill_process(pid, rustix::process::Signal::TERM);
            }
            if tokio::time::timeout(Duration::from_secs(1), child.wait())
                .await
                .is_err()
            {
                let _ = child.start_kill();
                let _ = child.wait().await;
            }
        }
    };
    tokio::join!(wait_exit, drain);

    if let Some(err) = run_error {
        return Err(err);
    }
    Ok(())
}
