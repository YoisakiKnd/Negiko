use crate::{completions, messages, responses};
use async_trait::async_trait;
use eventsource_stream::{Event, EventStreamError, Eventsource};
use futures_util::{StreamExt, stream::BoxStream};
pub use negiko_protocol::resolve_api_key_for_model;
use negiko_protocol::{
    AnthropicAuthStyle, CanonicalThread, ContentBlock, ModelDescriptor, ProviderProfile, Role,
    TokenUsage, UnifiedEvent, WireProtocol,
};
use reqwest::{
    Client, StatusCode,
    header::{self, HeaderMap, HeaderName, HeaderValue},
};
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Clone, serde::Serialize)]
pub struct ToolDefinition {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

impl From<negiko_protocol::ToolSpec> for ToolDefinition {
    fn from(spec: negiko_protocol::ToolSpec) -> Self {
        Self {
            name: spec.name,
            description: spec.description,
            parameters: spec.parameters,
        }
    }
}
impl ToolDefinition {
    pub(crate) fn function(&self) -> Value {
        json!({"name":self.name,"description":self.description,"parameters":self.parameters})
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct LlmRequest<'a> {
    pub model: &'a str,
    pub thread: &'a CanonicalThread,
    pub tools: Vec<ToolDefinition>,
    pub max_output_tokens: Option<u32>,
    /// Responses reasoning configuration, e.g. {"effort":"medium"}.
    pub reasoning: Option<Value>,
    /// Messages extended thinking configuration.
    pub thinking: Option<Value>,
    /// Responses only. Must identify the most recent assistant turn; only
    /// subsequent messages (plus system instructions) are then sent.
    pub previous_response_id: Option<&'a str>,
    pub parse_think_tags: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_budget_tokens: Option<u32>,
}

impl<'a> LlmRequest<'a> {
    pub(crate) fn ordered_tools(&self) -> Vec<&ToolDefinition> {
        let mut tools: Vec<_> = self.tools.iter().collect();
        // A lazy registry already canonicalizes each batch; don't interleave
        // newly activated groups with an existing cached prefix.
        if !tools.iter().any(|t| t.name == "activate_tool_group") {
            tools.sort_by_cached_key(|t| (negiko_toksave::tool_priority(&t.name), &t.name));
        }
        tools
    }
    pub(crate) fn instruction(&self) -> Option<&str> {
        self.system_prompt
            .as_deref()
            .filter(|v| !v.trim().is_empty())
    }
    pub fn new(model: &'a str, thread: &'a CanonicalThread) -> Self {
        Self {
            model,
            thread,
            tools: Vec::new(),
            max_output_tokens: None,
            reasoning: None,
            thinking: None,
            previous_response_id: None,
            parse_think_tags: false,
            system_prompt: None,
            temperature: None,
            reasoning_effort: None,
            thinking_budget_tokens: None,
        }
    }
}

#[derive(Debug, Error)]
pub enum LlmError {
    #[error("invalid request: {0}")]
    InvalidRequest(&'static str),
    #[error("HTTP transport: {0}")]
    Http(#[from] reqwest::Error),
    #[error("provider returned HTTP {status} ({detail}): {message}", detail = .code.as_deref().unwrap_or("upstream"))]
    Status {
        status: StatusCode,
        code: Option<String>,
        message: String,
    },
    #[error("SSE transport: {0}")]
    Sse(String),
    #[error("invalid SSE JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("invalid provider stream: {0}")]
    Protocol(&'static str),
    #[error("provider disconnected before terminal event")]
    UnexpectedEof,
}

pub type TurnStream = BoxStream<'static, Result<UnifiedEvent, LlmError>>;

#[derive(Clone, Copy)]
pub struct TurnTarget<'a> {
    pub provider: &'a ProviderProfile,
    pub model: &'a str,
    /// Optional per-provider quota ceiling, in addition to the requested limit.
    pub cap: Option<u32>,
}

fn request_timeout(provider: &ProviderProfile) -> Result<Option<Duration>, LlmError> {
    match provider.timeout_secs {
        Some(secs @ 1..=600) => Ok(Some(Duration::from_secs(u64::from(secs)))),
        None => Ok(None),
        _ => Err(LlmError::InvalidRequest("timeout must be 1..=600 seconds")),
    }
}

#[async_trait]
pub trait LlmDriver: Send + Sync {
    async fn stream_turn(
        &self,
        provider: &ProviderProfile,
        api_key: &str,
        req: &LlmRequest<'_>,
    ) -> Result<TurnStream, LlmError>;
}

#[derive(Clone)]
pub struct LlmClient {
    http: Client,
}

#[async_trait]
impl LlmDriver for LlmClient {
    async fn stream_turn(
        &self,
        provider: &ProviderProfile,
        api_key: &str,
        req: &LlmRequest<'_>,
    ) -> Result<TurnStream, LlmError> {
        LlmClient::stream_turn(self, provider, api_key, req).await
    }
}

impl LlmClient {
    pub fn new() -> Result<Self, LlmError> {
        // Never forward custom credential headers to a redirect target.
        let http = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(180))
            .build()?;
        Ok(Self { http })
    }

    /// Discover models without following redirects or surfacing arbitrary upstream diagnostics.
    pub async fn discover_models(
        &self,
        provider: &ProviderProfile,
        api_key: &str,
    ) -> Result<Vec<ModelDescriptor>, LlmError> {
        let mut auth = headers(provider, api_key)?;
        auth.insert(header::ACCEPT, HeaderValue::from_static("application/json"));
        let url = reqwest::Url::parse(&format!(
            "{}/models",
            provider.base_url.trim_end_matches('/')
        ))
        .map_err(|_| LlmError::InvalidRequest("invalid provider URL"))?;
        if !matches!(url.scheme(), "https" | "http")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(LlmError::InvalidRequest("invalid provider URL"));
        }
        let mut response = self
            .http
            .get(url)
            .headers(auth)
            .timeout(request_timeout(provider)?.unwrap_or(Duration::from_secs(30)))
            .send()
            .await
            .map_err(reqwest::Error::without_url)?;
        if !response.status().is_success() {
            return Err(LlmError::Status {
                status: response.status(),
                code: None,
                message: "model discovery failed".into(),
            });
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(reqwest::Error::without_url)?
        {
            if bytes.len() + chunk.len() > 8 * 1024 * 1024 {
                return Err(LlmError::Protocol("model list too large"));
            }
            bytes.extend_from_slice(&chunk);
        }
        let json: Value =
            serde_json::from_slice(&bytes).map_err(|_| LlmError::Protocol("invalid model list"))?;
        let rows = json
            .as_array()
            .or_else(|| json["data"].as_array())
            .or_else(|| json["models"].as_array())
            .ok_or(LlmError::Protocol("expected model list"))?;
        let mut models = std::collections::BTreeMap::new();
        for row in rows {
            let Some(id) = row
                .as_str()
                .or_else(|| row["id"].as_str())
                .or_else(|| row["model"].as_str())
                .map(str::trim)
                .filter(|id| !id.is_empty())
            else {
                continue;
            };
            let supports = |param: &str| {
                row["supported_parameters"]
                    .as_array()
                    .is_some_and(|params| params.iter().any(|p| p == param))
            };
            let display_name = row["display_name"]
                .as_str()
                .or_else(|| row["name"].as_str())
                .map(str::to_owned);
            let context_window = ["context_window", "context_length", "max_input_tokens"]
                .iter()
                .find_map(|k| row[k].as_u64())
                .or_else(|| row["top_provider"]["context_length"].as_u64());
            models.entry(id).or_insert_with(|| ModelDescriptor {
                id: id.to_owned(),
                display_name,
                context_window,
                supports_tools: row["supports_tools"] == true || supports("tools"),
                supports_vision: row["supports_vision"] == true
                    || row["architecture"]["input_modalities"]
                        .as_array()
                        .is_some_and(|m| m.iter().any(|v| v == "image")),
                supports_reasoning: row["supports_reasoning"] == true
                    || supports("reasoning")
                    || supports("reasoning_effort"),
            });
        }
        if !rows.is_empty() && models.is_empty() {
            return Err(LlmError::Protocol("model list has no IDs"));
        }
        Ok(models.into_values().collect())
    }

    /// Dropping the returned stream cancels the HTTP body, without a background task.
    pub async fn stream_turn(
        &self,
        provider: &ProviderProfile,
        api_key: &str,
        req: &LlmRequest<'_>,
    ) -> Result<TurnStream, LlmError> {
        self.open(provider, api_key, req, Instant::now()).await
    }

    /// The selected target accompanies both success and failure so the gateway
    /// can bill the correct account and redact the right provider's errors.
    pub async fn stream_turn_with_fallbacks<'a>(
        &self,
        req: &LlmRequest<'_>,
        primary: TurnTarget<'a>,
        fallbacks: &[TurnTarget<'a>],
    ) -> (TurnTarget<'a>, Result<TurnStream, LlmError>) {
        let started = Instant::now();
        let mut target = primary;
        let mut remaining = fallbacks.iter();
        let mut request = req.clone();
        loop {
            request.model = target.model;
            request.max_output_tokens = match (req.max_output_tokens, target.cap) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            };
            let p = target.provider;
            let result = self
                .open(
                    p,
                    p.api_key.as_deref().unwrap_or_default(),
                    &request,
                    started,
                )
                .await;
            let Some(next) = remaining.next() else {
                return (target, result);
            };
            // Buffer only the synthetic start. Once any content or tool event
            // is seen we irrevocably hand off this stream, including later errors.
            if let Ok(mut stream) = result {
                let mut prefix = Vec::with_capacity(2);
                while let Some(Ok(event)) = stream.next().await {
                    if matches!(event, UnifiedEvent::Error { .. }) {
                        break;
                    }
                    let start = matches!(event, UnifiedEvent::TurnStarted { .. });
                    prefix.push(Ok(event));
                    if !start {
                        return (
                            target,
                            Ok(Box::pin(futures_util::stream::iter(prefix).chain(stream))),
                        );
                    }
                }
            }
            target = *next;
            // Response IDs are scoped to the primary endpoint.
            request.previous_response_id = None;
        }
    }

    async fn open(
        &self,
        provider: &ProviderProfile,
        api_key: &str,
        req: &LlmRequest<'_>,
        started: Instant,
    ) -> Result<TurnStream, LlmError> {
        if provider.disabled {
            return Err(LlmError::InvalidRequest("provider disabled"));
        }
        let api_key = resolve_api_key_for_model(api_key, &provider.key_routes, req.model);
        validate(req)?;
        let (path, mut body, decoder): (&str, Value, Box<dyn Decoder>) = match provider.protocol {
            WireProtocol::OpenAiResponses => (
                "responses",
                responses::body(req),
                Box::<responses::Responses>::default(),
            ),
            WireProtocol::OpenAiCompletions => (
                "chat/completions",
                completions::body(req),
                Box::new(completions::Completions::new(req.parse_think_tags)),
            ),
            WireProtocol::AnthropicMessages => (
                "messages",
                messages::body(req)?,
                Box::<messages::Messages>::default(),
            ),
        };
        if let Some(temp) = req.temperature
            && (provider.protocol != WireProtocol::AnthropicMessages
                || body["thinking"].is_null()
                || body["thinking"]["type"] == "disabled"
                || temp == 1.0)
        {
            body["temperature"] = json!(temp);
        }
        let url = format!("{}/{path}", provider.base_url.trim_end_matches('/'));
        if let Some(tools) = body.get_mut("tools") {
            tools.sort_all_objects();
        }
        let mut request = self
            .http
            .post(url)
            .headers(headers(provider, api_key)?)
            .json(&body);
        if let Some(timeout) = request_timeout(provider)? {
            request = request.timeout(timeout);
        }
        // Only retry *status responses*. Transport ambiguity, SSE failures
        // and any error after handing off the body are never replayed.
        let mut attempt = 0;
        let res = loop {
            let res = request
                .try_clone()
                .ok_or(LlmError::Protocol("non-replayable JSON request"))?
                .send()
                .await
                .map_err(reqwest::Error::without_url)?;
            if attempt == 3 || !matches!(res.status().as_u16(), 429 | 502 | 503 | 504) {
                break res;
            }
            let delay = retry_delay(res.headers(), attempt);
            drop(res);
            tokio::time::sleep(delay).await;
            attempt += 1;
        };
        if !res.status().is_success() {
            return Err(status_error(res).await);
        }
        Ok(stream(
            res,
            provider.provider_id.clone(),
            decoder,
            started,
            format!("{}:{}", provider.provider_id, req.model),
        ))
    }
}

fn retry_delay(headers: &HeaderMap, attempt: u32) -> Duration {
    let hint = headers
        .get(header::RETRY_AFTER)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| {
            s.parse().ok().map(Duration::from_secs).or_else(|| {
                httpdate::parse_http_date(s)
                    .ok()?
                    .duration_since(std::time::SystemTime::now())
                    .ok()
            })
        })
        .unwrap_or_default();
    let backoff =
        Duration::from_millis((100 << attempt) + u64::from(Uuid::new_v4().as_bytes()[0]) % 100);
    hint.max(backoff).min(Duration::from_secs(15))
}

/// Stop polling at the limit, even if the upstream keeps its connection open.
/// A broken body must not obscure the status or the prefix already received.
async fn status_error(mut res: reqwest::Response) -> LlmError {
    const LIMIT: usize = 16 * 1024;
    let status = res.status();
    let mut bytes = Vec::new();
    while bytes.len() < LIMIT {
        let Ok(Some(chunk)) = res.chunk().await else {
            break;
        };
        bytes.extend_from_slice(&chunk[..chunk.len().min(LIMIT - bytes.len())]);
    }
    let body = serde_json::from_slice::<Value>(&bytes).unwrap_or_default();
    let error = body.get("error").unwrap_or(&body);
    let code = match &error["code"] {
        Value::Number(n) => Some(n.to_string()),
        value => value
            .as_str()
            .filter(|s| !s.is_empty())
            .or_else(|| error["type"].as_str())
            .map(str::to_owned),
    };
    let mut message = match error["message"].as_str().or_else(|| error.as_str()) {
        Some(text) => text.trim().to_owned(),
        None => String::from_utf8_lossy(&bytes).trim().to_owned(),
    };
    // Lossy replacement of a split UTF-8 sequence may expand the final bytes.
    message.truncate(message.floor_char_boundary(LIMIT));
    if message.is_empty() {
        message = status
            .canonical_reason()
            .unwrap_or("empty response")
            .to_owned();
    }
    LlmError::Status {
        status,
        code,
        message,
    }
}

fn validate(req: &LlmRequest<'_>) -> Result<(), LlmError> {
    if !matches!(
        req.reasoning_effort.as_deref(),
        None | Some("low" | "medium" | "high")
    ) {
        return Err(LlmError::InvalidRequest("unknown reasoning effort"));
    }
    if req.temperature.is_some_and(|n| !n.is_finite() || n < 0.) {
        return Err(LlmError::InvalidRequest("invalid temperature"));
    }
    if req.model.trim().is_empty() || req.max_output_tokens == Some(0) {
        return Err(LlmError::InvalidRequest(
            "missing model or zero token budget",
        ));
    }
    for msg in &req.thread.messages {
        for block in &msg.blocks {
            let valid = match block {
                ContentBlock::Text { .. } => msg.role != Role::Tool,
                ContentBlock::Thinking { .. } | ContentBlock::ToolUse { .. } => {
                    msg.role == Role::Assistant
                }
                ContentBlock::Image { .. } => msg.role == Role::User,
                ContentBlock::ToolResult { .. } => matches!(msg.role, Role::Tool | Role::User),
            };
            if !valid {
                return Err(LlmError::InvalidRequest(
                    "incompatible message role and block",
                ));
            }
        }
    }
    Ok(())
}

fn headers(provider: &ProviderProfile, key: &str) -> Result<HeaderMap, LlmError> {
    let mut headers = HeaderMap::new();
    let invalid = || LlmError::InvalidRequest("invalid or reserved HTTP header");
    for (name, value) in &provider.extra_headers {
        let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| invalid())?;
        if matches!(
            name.as_str(),
            "authorization"
                | "x-api-key"
                | "anthropic-version"
                | "host"
                | "content-length"
                | "transfer-encoding"
                | "content-type"
                | "accept"
                | "connection"
        ) {
            return Err(invalid());
        }
        let mut value = HeaderValue::from_str(value).map_err(|_| invalid())?;
        value.set_sensitive(true);
        headers.insert(name, value);
    }
    headers.insert(
        header::ACCEPT,
        HeaderValue::from_static("text/event-stream"),
    );
    let anthropic = provider.protocol == WireProtocol::AnthropicMessages;
    if anthropic {
        headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
    }
    let (name, credential) = if anthropic && provider.auth_style == AnthropicAuthStyle::XApiKey {
        (
            HeaderName::from_static("x-api-key"),
            HeaderValue::from_str(key),
        )
    } else {
        (
            header::AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {key}")),
        )
    };
    let mut credential = credential.map_err(|_| invalid())?;
    credential.set_sensitive(true);
    headers.insert(name, credential);
    Ok(headers)
}

pub(crate) trait Decoder: Send {
    fn decode(
        &mut self,
        kind: &str,
        value: &Value,
        out: &mut Vec<UnifiedEvent>,
    ) -> Result<(), LlmError>;
}

// Bound memory even when a gateway never sends an SSE record delimiter.
// Count bytes only: eventsource-stream still owns UTF-8, CRLF and data folding.
#[derive(Default)]
struct FrameLimit {
    bytes: usize,
    empty_line: bool,
    after_cr: bool,
}

impl FrameLimit {
    const MAX: usize = 16 * 1024 * 1024;

    fn check(&mut self, chunk: &[u8]) -> Result<(), LlmError> {
        for &byte in chunk {
            self.bytes += 1;
            if self.bytes > Self::MAX {
                return Err(LlmError::Protocol("SSE record exceeds 16 MiB"));
            }
            if byte == b'\n' && self.after_cr {
                self.after_cr = false;
                continue;
            }
            self.after_cr = byte == b'\r';
            let newline = self.after_cr || byte == b'\n';
            if newline && self.empty_line {
                self.bytes = 0;
            }
            self.empty_line = newline;
        }
        Ok(())
    }
}

fn provider_error(kind: &str, value: &Value) -> UnifiedEvent {
    let err = value
        .pointer("/response/error")
        .or_else(|| value.get("error"))
        .filter(|v| !v.is_null())
        .unwrap_or(value);
    UnifiedEvent::Error {
        code: err["code"]
            .as_str()
            .or_else(|| err["type"].as_str())
            .unwrap_or(kind)
            .into(),
        message: err["message"]
            .as_str()
            .or_else(|| err.as_str())
            .unwrap_or("provider error")
            .into(),
    }
}

fn decode_frame(
    frame: Event,
    decoder: &mut dyn Decoder,
    out: &mut Vec<UnifiedEvent>,
) -> Result<(), LlmError> {
    let data = frame.data.trim();
    if data == "[DONE]" {
        return decoder.decode(data, &Value::Null, out);
    }
    let value: Value = serde_json::from_str(data)?;
    let kind = value["type"].as_str().unwrap_or(&frame.event);
    if matches!(kind, "error" | "response.failed")
        || frame.event == "error"
        || !value["error"].is_null()
    {
        out.push(provider_error(kind, &value));
        return Ok(());
    }
    decoder.decode(kind, &value, out)
}

fn stream(
    res: reqwest::Response,
    provider: String,
    mut decoder: Box<dyn Decoder>,
    started: Instant,
    resolved_model: String,
) -> TurnStream {
    let mut limit = FrameLimit::default();
    let mut sse = res
        .bytes_stream()
        .map(move |chunk| {
            let bytes = chunk.map_err(reqwest::Error::without_url)?;
            limit.check(&bytes)?;
            Ok::<_, LlmError>(bytes)
        })
        .eventsource();
    Box::pin(async_stream::try_stream! {
        let mut start = Some(UnifiedEvent::TurnStarted {
            turn_id: Uuid::new_v4(),
            provider_or_agent: provider,
        });
        let mut events = Vec::new();
        let mut first = None;
        let mut resolved_model = Some(resolved_model);
        while let Some(frame) = sse.next().await {
            let frame = frame.map_err(|err| match err {
                EventStreamError::Transport(inner) => inner,
                other => LlmError::Sse(other.to_string()),
            })?;
            if frame.data.trim().is_empty() || frame.event == "ping" { continue; }
            decode_frame(frame, decoder.as_mut(), &mut events)?;
            // Timestamp the decoded frame before yielding TurnStarted: a slow
            // consumer must not delay TTFT for a delta already in this frame.
            let elapsed = started.elapsed().as_millis() as u64;
            if let Some(event) = start.take() { yield event; }
            for mut event in events.drain(..) {
                match &mut event {
                    UnifiedEvent::ThinkingDelta {..} | UnifiedEvent::TextDelta {..} | UnifiedEvent::ToolCallStarted {..} => {
                        first.get_or_insert(elapsed);
                    }
                    UnifiedEvent::TurnCompleted {response_id,..} => {
                        let meta = response_id.get_or_insert_default();
                        meta.ttft_ms = first;
                        meta.duration_ms = Some(elapsed);
                        meta.resolved_model = resolved_model.take();
                    }
                    _ => {}
                }
                let terminal = matches!(event, UnifiedEvent::TurnCompleted { .. } | UnifiedEvent::Error { .. });
                yield event;
                if terminal { return; }
            }
        }
        Err(LlmError::UnexpectedEof)?;
    })
}

pub(crate) fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str, LlmError> {
    value[key]
        .as_str()
        .ok_or(LlmError::Protocol("missing required string field"))
}

pub(crate) fn text(out: &mut Vec<UnifiedEvent>, chunk: &str, thinking: bool) {
    if !chunk.is_empty() {
        out.push(if thinking {
            UnifiedEvent::ThinkingDelta {
                text: chunk.into(),
                signature_delta: None,
            }
        } else {
            UnifiedEvent::TextDelta { text: chunk.into() }
        });
    }
}

pub(crate) fn start_call(
    out: &mut Vec<UnifiedEvent>,
    id: &str,
    name: &str,
) -> Result<(), LlmError> {
    if id.is_empty() || name.is_empty() {
        return Err(LlmError::Protocol("incomplete tool identity"));
    }
    out.push(UnifiedEvent::ToolCallStarted {
        call_id: id.into(),
        name: name.into(),
        title: None,
    });
    Ok(())
}

pub(crate) fn args(out: &mut Vec<UnifiedEvent>, id: &str, chunk: &str) {
    if !chunk.is_empty() {
        out.push(UnifiedEvent::ToolCallArgsDelta {
            call_id: id.into(),
            args_chunk: chunk.into(),
        });
    }
}

pub(crate) fn openai_usage(value: &Value) -> Option<TokenUsage> {
    value.as_object()?;
    let count = |a: &str, b: &str| {
        value
            .pointer(a)
            .or_else(|| value.pointer(b))
            .and_then(Value::as_u64)
            .unwrap_or_default()
    };
    Some(TokenUsage {
        input_tokens: count("/input_tokens", "/prompt_tokens"),
        output_tokens: count("/output_tokens", "/completion_tokens"),
        cache_read_input_tokens: count(
            "/input_tokens_details/cached_tokens",
            "/prompt_tokens_details/cached_tokens",
        )
        .max(count(
            "/prompt_cache_hit_tokens",
            "/cache_read_input_tokens",
        )),
        reasoning_tokens: count(
            "/output_tokens_details/reasoning_tokens",
            "/completion_tokens_details/reasoning_tokens",
        ),
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_limit_is_not_reset_by_a_split_crlf_or_multiline_data() {
        let mut limit = FrameLimit {
            bytes: FrameLimit::MAX - 4,
            ..Default::default()
        };
        limit.check(b"a\r").unwrap();
        limit.check(b"\nb").unwrap();
        assert!(matches!(limit.check(b"!"), Err(LlmError::Protocol(_))));
    }

    #[test]
    fn record_limit_resets_across_chunks_for_all_sse_delimiters() {
        for sep in ["\n\n", "\r\r", "\r\n\r\n"] {
            let mut limit = FrameLimit {
                bytes: FrameLimit::MAX - 4,
                ..Default::default()
            };
            for byte in sep.bytes() {
                limit.check(&[byte]).unwrap();
            }
            limit.check(b"data: next").unwrap();
        }
    }
}
