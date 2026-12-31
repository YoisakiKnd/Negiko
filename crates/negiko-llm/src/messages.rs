use crate::router::{Decoder, LlmError, LlmRequest, args, field, start_call, text};
use negiko_protocol::{ContentBlock, Role, TokenUsage, UnifiedEvent};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn block(block: &ContentBlock) -> Result<Option<Value>, LlmError> {
    Ok(Some(match block {
        ContentBlock::Text { text } if !text.is_empty() => json!({"type":"text","text":text}),
        // Other providers' unsigned reasoning cannot be replayed as a signed block.
        ContentBlock::Thinking {
            text,
            signature: Some(sig),
        } if !sig.is_empty() => json!({"type":"thinking","thinking":text,"signature":sig}),
        ContentBlock::Thinking { .. } | ContentBlock::Text { .. } => return Ok(None),
        ContentBlock::Image {
            mime_type,
            data_base64,
        } => {
            json!({"type":"image","source":{"type":"base64","media_type":mime_type,"data":data_base64}})
        }
        ContentBlock::ToolUse {
            call_id,
            name,
            input_json,
        } => {
            let input: Value = serde_json::from_str(input_json)
                .map_err(|_| LlmError::InvalidRequest("invalid tool JSON"))?;
            if !input.is_object() {
                return Err(LlmError::InvalidRequest("tool input must be an object"));
            }
            json!({"type":"tool_use","id":call_id,"name":name,"input":input})
        }
        ContentBlock::ToolResult {
            call_id,
            content,
            is_error,
        } => {
            json!({"type":"tool_result","tool_use_id":call_id,"content":content,"is_error":is_error})
        }
    }))
}

fn cache_tail(blocks: &mut [Value]) {
    if let Some(last) = blocks.last_mut().filter(|b| b["type"] != "thinking") {
        last["cache_control"] = json!({"type":"ephemeral"});
    }
}

pub(crate) fn body(req: &LlmRequest<'_>) -> Result<Value, LlmError> {
    let mut system = Vec::new();
    if let Some(prompt) = req.instruction() {
        system.push(json!({"type":"text","text":prompt}));
    }
    let mut turns: Vec<(Role, Vec<Value>)> = Vec::new();
    for msg in &req.thread.messages {
        let role = if msg.role == Role::Tool {
            Role::User
        } else {
            msg.role
        };
        for item in &msg.blocks {
            let Some(part) = block(item)? else {
                continue;
            };
            if role == Role::System {
                system.push(part);
                continue;
            }
            match turns.last_mut() {
                Some((last, parts)) if *last == role => parts.push(part),
                _ => turns.push((role, vec![part])),
            }
        }
    }
    // A single system breakpoint covers its entire prefix. Together with the
    // previous and current turn this stays below Anthropic's four-point limit.
    cache_tail(&mut system);
    let cache_from = turns.len().saturating_sub(2);
    let mut messages = Vec::new();
    for (index, (role, mut parts)) in turns.into_iter().enumerate() {
        if role == Role::User {
            // Anthropic requires all tool results before any user text/images.
            parts.sort_by_key(|part| part["type"] != "tool_result");
        }
        if index >= cache_from {
            cache_tail(&mut parts);
        }
        messages.push(json!({"role":role,"content":parts}));
    }
    let budget = req
        .thinking_budget_tokens
        .or(match req.reasoning_effort.as_deref() {
            Some("low") => Some(2048),
            Some("medium") => Some(8192),
            Some("high") => Some(16384),
            _ => None,
        });
    let max_tokens = req.max_output_tokens.unwrap_or_else(|| {
        budget
            .filter(|_| req.thinking.is_none())
            .unwrap_or_default()
            .saturating_add(4096)
    });
    let mut body = json!({
        "model": req.model, "stream": true,
        "max_tokens": max_tokens, "messages": messages
    });
    if !system.is_empty() {
        body["system"] = Value::Array(system);
    }
    if let Some(thinking) = &req.thinking {
        body["thinking"] = thinking.clone();
    } else if let Some(budget) = budget {
        let budget = budget.min(max_tokens.saturating_sub(1));
        if budget < 1024 {
            return Err(LlmError::InvalidRequest(
                "Anthropic thinking requires at least 1024 tokens below max_tokens",
            ));
        }
        body["thinking"] = json!({"type":"enabled","budget_tokens":budget});
    }
    if !req.tools.is_empty() {
        body["tools"] = Value::Array(
            req.ordered_tools()
                .into_iter()
                .map(|tool| {
                    json!({
                        "name": tool.name, "description": tool.description,
                        "input_schema": tool.parameters
                    })
                })
                .collect(),
        );
        // Fourth and final breakpoint, before the potentially volatile system prompt.
        cache_tail(body["tools"].as_array_mut().unwrap());
    }
    Ok(body)
}

enum Block {
    Text,
    Thinking,
    Tool { id: String, has_input: bool },
    Other,
}

#[derive(Default)]
pub(crate) struct Messages {
    started: bool,
    blocks: BTreeMap<u64, Block>,
    stop: Option<String>,
    usage: Option<TokenUsage>,
}

fn index(v: &Value) -> Result<u64, LlmError> {
    v["index"]
        .as_u64()
        .ok_or(LlmError::Protocol("missing content block index"))
}

fn signature(out: &mut Vec<UnifiedEvent>, chunk: &str) {
    if !chunk.is_empty() {
        out.push(UnifiedEvent::ThinkingDelta {
            text: String::new(),
            signature_delta: Some(chunk.into()),
        });
    }
}

impl Messages {
    fn usage(&mut self, v: &Value) {
        if !v.is_object() {
            return;
        }
        // message_delta counts are cumulative and may omit the input fields.
        let usage = self.usage.get_or_insert_default();
        for (key, count) in [
            ("input_tokens", &mut usage.input_tokens),
            ("output_tokens", &mut usage.output_tokens),
            (
                "cache_read_input_tokens",
                &mut usage.cache_read_input_tokens,
            ),
            (
                "cache_creation_input_tokens",
                &mut usage.cache_creation_input_tokens,
            ),
        ] {
            if let Some(n) = v[key].as_u64() {
                *count = n;
            }
        }
    }

    fn begin(&mut self, v: &Value, out: &mut Vec<UnifiedEvent>) -> Result<(), LlmError> {
        let index = index(v)?;
        let b = &v["content_block"];
        let block = match field(b, "type")? {
            "text" => {
                text(out, b["text"].as_str().unwrap_or_default(), false);
                Block::Text
            }
            "thinking" => {
                text(out, b["thinking"].as_str().unwrap_or_default(), true);
                if let Some(sig) = b["signature"].as_str() {
                    signature(out, sig);
                }
                Block::Thinking
            }
            "tool_use" => {
                let id = field(b, "id")?;
                start_call(out, id, field(b, "name")?)?;
                let has_input = b["input"].as_object().is_some_and(|obj| !obj.is_empty());
                if has_input {
                    args(out, id, &b["input"].to_string());
                }
                Block::Tool {
                    id: id.into(),
                    has_input,
                }
            }
            _ => Block::Other,
        };
        if self.blocks.insert(index, block).is_some() {
            return Err(LlmError::Protocol("duplicate content block"));
        }
        Ok(())
    }

    fn delta(&mut self, v: &Value, out: &mut Vec<UnifiedEvent>) -> Result<(), LlmError> {
        let block = self
            .blocks
            .get_mut(&index(v)?)
            .ok_or(LlmError::Protocol("delta outside content block"))?;
        let d = &v["delta"];
        match (field(d, "type")?, block) {
            ("text_delta", Block::Text) => text(out, field(d, "text")?, false),
            ("thinking_delta", Block::Thinking) => text(out, field(d, "thinking")?, true),
            ("signature_delta", Block::Thinking) => signature(out, field(d, "signature")?),
            ("input_json_delta", Block::Tool { id, has_input }) => {
                let chunk = field(d, "partial_json")?;
                *has_input |= !chunk.is_empty();
                args(out, id, chunk);
            }
            (_, Block::Other) => {}
            ("text_delta" | "thinking_delta" | "signature_delta" | "input_json_delta", _) => {
                return Err(LlmError::Protocol("delta does not match block type"));
            }
            _ => {}
        }
        Ok(())
    }
}

impl Decoder for Messages {
    fn decode(
        &mut self,
        kind: &str,
        v: &Value,
        out: &mut Vec<UnifiedEvent>,
    ) -> Result<(), LlmError> {
        match kind {
            "message_start" => {
                if self.started {
                    return Err(LlmError::Protocol("duplicate message_start"));
                }
                self.started = true;
                self.usage(&v["message"]["usage"]);
            }
            _ if !self.started => return Err(LlmError::Protocol("missing message_start")),
            "content_block_start" => self.begin(v, out)?,
            "content_block_delta" => self.delta(v, out)?,
            "content_block_stop" => {
                let block = self
                    .blocks
                    .remove(&index(v)?)
                    .ok_or(LlmError::Protocol("unmatched content_block_stop"))?;
                if let Block::Tool {
                    id,
                    has_input: false,
                } = block
                {
                    args(out, &id, "{}");
                }
            }
            "message_delta" => {
                if let Some(stop) = v["delta"]["stop_reason"].as_str() {
                    self.stop = Some(stop.into());
                }
                self.usage(&v["usage"]);
            }
            "message_stop" => {
                if !self.blocks.is_empty() {
                    return Err(LlmError::Protocol("unfinished content block"));
                }
                out.push(UnifiedEvent::TurnCompleted {
                    response_id: None,
                    usage: self.usage,
                    stop_reason: self.stop.take().unwrap_or_else(|| "end_turn".into()),
                });
            }
            _ => {}
        }
        Ok(())
    }
}
