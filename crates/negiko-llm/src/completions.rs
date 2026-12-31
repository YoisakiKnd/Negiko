use crate::router::{Decoder, LlmError, LlmRequest, args, openai_usage, start_call, text};
use negiko_protocol::{ContentBlock, Role, TokenUsage, UnifiedEvent};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Default)]
struct Message {
    role: Option<Role>,
    parts: Vec<Value>,
    calls: Vec<Value>,
}

impl Message {
    fn flush(&mut self, messages: &mut Vec<Value>) {
        let Self {
            role,
            mut parts,
            calls,
        } = std::mem::take(self);
        if parts.is_empty() && calls.is_empty() {
            return;
        }
        let content = if parts.is_empty() {
            Value::Null
        } else if parts.len() == 1 && parts[0]["type"] == "text" {
            parts[0]["text"].take()
        } else {
            Value::Array(parts)
        };
        let mut message = json!({"role":role,"content":content});
        if !calls.is_empty() {
            message["tool_calls"] = Value::Array(calls);
        }
        messages.push(message);
    }
}

pub(crate) fn body(req: &LlmRequest<'_>) -> Value {
    let mut messages = Vec::new();
    if let Some(prompt) = req.instruction() {
        messages.push(json!({"role":Role::System,"content":prompt}));
    }
    let mut current = Message::default();
    for message in &req.thread.messages {
        let mut first = true;
        for block in &message.blocks {
            if current.role != Some(message.role) {
                current.flush(&mut messages);
            }
            current.role = Some(message.role);
            match block {
                ContentBlock::Text { text } => {
                    if let Some(Value::String(prev)) =
                        current.parts.last_mut().and_then(|p| p.get_mut("text"))
                    {
                        if first {
                            prev.push('\n');
                        }
                        prev.push_str(text);
                    } else {
                        current.parts.push(json!({"type": "text", "text": text}));
                    }
                }
                ContentBlock::Image {
                    mime_type,
                    data_base64,
                } => {
                    current.parts.push(json!({
                        "type": "image_url",
                        "image_url": {"url": format!("data:{mime_type};base64,{data_base64}")}
                    }));
                }
                ContentBlock::ToolUse {
                    call_id,
                    name,
                    input_json,
                } => {
                    current.calls.push(json!({
                        "type": "function", "id": call_id,
                        "function": {"name": name, "arguments": input_json}
                    }));
                }
                ContentBlock::ToolResult {
                    call_id, content, ..
                } => {
                    current.flush(&mut messages);
                    messages
                        .push(json!({"role": "tool", "tool_call_id": call_id, "content": content}));
                }
                // Private reasoning is not assistant-visible text in standard Chat.
                ContentBlock::Thinking { .. } => continue,
            }
            first = false;
        }
    }
    current.flush(&mut messages);
    let mut body = json!({
        "model": req.model, "messages": messages,
        "stream": true, "stream_options": {"include_usage": true}
    });
    if let Some(effort) = &req.reasoning_effort {
        body["reasoning_effort"] = json!(effort);
    }
    if let Some(limit) = req.max_output_tokens {
        body["max_completion_tokens"] = limit.into();
    }
    if !req.tools.is_empty() {
        body["tools"] = Value::Array(
            req.ordered_tools()
                .into_iter()
                .map(|t| json!({"type":"function","function":t.function()}))
                .collect(),
        );
    }
    body
}

#[derive(Default)]
struct Call {
    id: String,
    name: String,
    started: bool,
}

impl Call {
    fn start(&mut self, out: &mut Vec<UnifiedEvent>) -> Result<(), LlmError> {
        if !self.started {
            start_call(out, &self.id, &self.name)?;
            self.started = true;
        }
        Ok(())
    }

    fn update(&mut self, delta: &Value, out: &mut Vec<UnifiedEvent>) -> Result<(), LlmError> {
        let id = delta["id"].as_str().unwrap_or_default();
        let name = delta["function"]["name"].as_str().unwrap_or_default();
        if !self.started {
            self.id.push_str(id);
            self.name.push_str(name);
        } else if (!id.is_empty() && id != self.id) || (!name.is_empty() && name != self.name) {
            return Err(LlmError::Protocol("tool identity changed after arguments"));
        }
        // Gate start on the first nonempty argument so gateways can split
        // both identity fields across several initial deltas.
        if let Some(chunk) = delta["function"]["arguments"]
            .as_str()
            .filter(|s| !s.is_empty())
        {
            self.start(out)?;
            args(out, &self.id, chunk);
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
enum Phase {
    Prefix,
    Thinking,
    Plain,
}

/// Only the leading tag pair is special. Hold back at most one partial
/// delimiter between chunks; no indexing into arbitrary UTF-8 code points.
struct ThinkParser {
    phase: Phase,
    pending: String,
}

impl ThinkParser {
    fn push(&mut self, chunk: &str, out: &mut Vec<UnifiedEvent>) {
        const OPEN: &str = "<think>";
        const CLOSE: &str = "</think>";
        if matches!(self.phase, Phase::Plain) {
            text(out, chunk, false);
            return;
        }
        self.pending.push_str(chunk);
        if matches!(self.phase, Phase::Prefix) {
            if self.pending.starts_with(OPEN) {
                self.pending.drain(..OPEN.len());
                self.phase = Phase::Thinking;
            } else if OPEN.starts_with(&self.pending) {
                return;
            } else {
                self.finish(out);
                return;
            }
        }
        if let Some((reason, answer)) = self.pending.split_once(CLOSE) {
            text(out, reason, true);
            text(out, answer, false);
            self.pending.clear();
            self.phase = Phase::Plain;
        } else {
            let held = (1..CLOSE.len())
                .rev()
                .find(|&n| self.pending.ends_with(&CLOSE[..n]))
                .unwrap_or(0);
            let end = self.pending.len() - held;
            text(out, &self.pending[..end], true);
            self.pending.drain(..end);
        }
    }

    fn finish(&mut self, out: &mut Vec<UnifiedEvent>) {
        text(out, &self.pending, matches!(self.phase, Phase::Thinking));
        self.pending.clear();
        self.phase = Phase::Plain;
    }
}

pub(crate) struct Completions {
    parser: ThinkParser,
    calls: BTreeMap<u64, Call>,
    stop: Option<String>,
    usage: Option<TokenUsage>,
}

impl Completions {
    pub fn new(parse_tags: bool) -> Self {
        Self {
            parser: ThinkParser {
                phase: if parse_tags {
                    Phase::Prefix
                } else {
                    Phase::Plain
                },
                pending: String::new(),
            },
            calls: BTreeMap::new(),
            stop: None,
            usage: None,
        }
    }
}

impl Decoder for Completions {
    fn decode(
        &mut self,
        kind: &str,
        v: &Value,
        out: &mut Vec<UnifiedEvent>,
    ) -> Result<(), LlmError> {
        if kind == "[DONE]" {
            self.parser.finish(out);
            for call in self.calls.values_mut() {
                call.start(out)?;
            }
            out.push(UnifiedEvent::TurnCompleted {
                response_id: None,
                usage: self.usage,
                stop_reason: self.stop.take().unwrap_or_else(|| "stop".into()),
            });
            return Ok(());
        }
        if let Some(usage) = openai_usage(&v["usage"]) {
            self.usage = Some(usage);
        }
        let Some(choices) = v["choices"].as_array() else {
            if v["usage"].is_object() {
                return Ok(());
            }
            return Err(LlmError::Protocol("missing choices"));
        };
        for choice in choices {
            if choice["index"].as_u64().unwrap_or_default() != 0 {
                continue;
            }
            let delta = &choice["delta"];
            for key in ["reasoning_content", "reasoning"] {
                if let Some(chunk) = delta[key].as_str() {
                    text(out, chunk, true);
                }
            }
            if let Some(chunk) = delta["content"].as_str() {
                self.parser.push(chunk, out);
            }
            if let Some(calls) = delta["tool_calls"].as_array() {
                self.parser.finish(out);
                for call in calls {
                    let index = call["index"]
                        .as_u64()
                        .ok_or(LlmError::Protocol("missing tool index"))?;
                    self.calls.entry(index).or_default().update(call, out)?;
                }
            }
            if let Some(reason) = choice["finish_reason"].as_str() {
                self.stop = Some(reason.into());
            }
        }
        Ok(())
    }
}
