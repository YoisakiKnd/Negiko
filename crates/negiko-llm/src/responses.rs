use crate::router::{Decoder, LlmError, LlmRequest, args, field, openai_usage, start_call, text};
use negiko_protocol::{ContentBlock, Role, UnifiedEvent};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn flush(input: &mut Vec<Value>, role: Role, parts: &mut Vec<Value>) {
    if parts.is_empty() {
        return;
    }
    // EasyInputMessage accepts plain assistant text, without inventing
    // provider-specific output message IDs, annotations or status fields.
    let content = if role == Role::Assistant {
        let text = parts
            .iter()
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        parts.clear();
        Value::String(text)
    } else {
        Value::Array(std::mem::take(parts))
    };
    input.push(json!({"type":"message","role":role,"content":content}));
}

pub(crate) fn body(req: &LlmRequest<'_>) -> Value {
    let mut input = Vec::new();
    let mut system: Vec<_> = req.instruction().into_iter().collect();
    let messages = &req.thread.messages;
    let from = req
        .previous_response_id
        .and_then(|_| messages.iter().rposition(|m| m.role == Role::Assistant))
        .map_or(0, |i| i + 1);
    for (i, msg) in messages.iter().enumerate() {
        if msg.role == Role::System {
            for block in &msg.blocks {
                if let ContentBlock::Text { text } = block {
                    system.push(text.as_str());
                }
            }
            continue;
        }
        if i < from {
            continue;
        }
        let mut parts = Vec::new();
        for block in &msg.blocks {
            match block {
                ContentBlock::Text { text } => {
                    parts.push(json!({"type": "input_text", "text": text}))
                }
                ContentBlock::Image {
                    mime_type,
                    data_base64,
                } => {
                    parts.push(json!({
                        "type": "input_image", "image_url": format!("data:{mime_type};base64,{data_base64}")
                    }));
                }
                ContentBlock::ToolUse {
                    call_id,
                    name,
                    input_json,
                } => {
                    flush(&mut input, msg.role, &mut parts);
                    input.push(json!({
                        "type": "function_call", "call_id": call_id, "name": name, "arguments": input_json
                    }));
                }
                ContentBlock::ToolResult {
                    call_id, content, ..
                } => {
                    flush(&mut input, msg.role, &mut parts);
                    input.push(json!({"type": "function_call_output", "call_id": call_id, "output": content}));
                }
                ContentBlock::Thinking { .. } => {}
            }
        }
        flush(&mut input, msg.role, &mut parts);
    }
    let mut body = json!({"model":req.model,"input":input,"stream":true});
    if !system.is_empty() {
        body["instructions"] = system.join("\n").into();
    }
    if let Some(id) = req.previous_response_id {
        body["previous_response_id"] = id.into();
    }
    if let Some(limit) = req.max_output_tokens {
        body["max_output_tokens"] = limit.into();
    }
    if let Some(reasoning) = &req.reasoning {
        body["reasoning"] = reasoning.clone();
    } else if let Some(effort) = &req.reasoning_effort {
        body["reasoning"] = json!({"effort":effort,"summary":"auto"});
    }
    if !req.tools.is_empty() {
        body["tools"] = Value::Array(
            req.ordered_tools()
                .into_iter()
                .map(|tool| {
                    let mut def = tool.function();
                    def["type"] = "function".into();
                    def
                })
                .collect(),
        );
    }
    body
}

#[derive(Default)]
pub(crate) struct Responses {
    response_id: Option<String>,
    created: bool,
    calls: BTreeMap<String, String>, // call ID -> arguments already emitted
    items: BTreeMap<String, String>, // output item ID -> call ID
    indices: BTreeMap<u64, String>,
}

impl Responses {
    fn id<'a>(&'a self, v: &'a Value) -> Result<&'a str, LlmError> {
        v["item_id"]
            .as_str()
            .and_then(|id| self.items.get(id))
            .or_else(|| {
                v["output_index"]
                    .as_u64()
                    .and_then(|i| self.indices.get(&i))
            })
            .map(String::as_str)
            .or_else(|| v["call_id"].as_str())
            .ok_or(LlmError::Protocol("unmapped function arguments"))
    }

    fn item(
        &mut self,
        item: &Value,
        index: Option<u64>,
        out: &mut Vec<UnifiedEvent>,
    ) -> Result<(), LlmError> {
        if item["type"] != "function_call" {
            return Ok(());
        }
        let id = field(item, "call_id")?;
        if !self.calls.contains_key(id) {
            start_call(out, id, field(item, "name")?)?;
            self.calls.insert(id.into(), String::new());
        }
        if let Some(item_id) = item["id"].as_str() {
            self.items.insert(item_id.into(), id.into());
        }
        if let Some(index) = index {
            self.indices.insert(index, id.into());
        }
        if let Some(full) = item["arguments"].as_str().filter(|a| !a.is_empty()) {
            self.arguments(id, full, true, out)?;
        }
        Ok(())
    }

    fn arguments(
        &mut self,
        id: &str,
        value: &str,
        snapshot: bool,
        out: &mut Vec<UnifiedEvent>,
    ) -> Result<(), LlmError> {
        let seen = self
            .calls
            .get_mut(id)
            .ok_or(LlmError::Protocol("unknown call"))?;
        // Done events repeat the complete arguments. Recover a missing tail
        // without replaying bytes already delivered as deltas.
        let delta = if !snapshot || seen.is_empty() {
            value
        } else if let Some(suffix) = value.strip_prefix(seen.as_str()) {
            suffix
        } else {
            // Some gateways reserialize the finished object. Keep the exact
            // streamed bytes; two parse failures must never count as equality.
            return match (
                serde_json::from_str::<Value>(seen),
                serde_json::from_str::<Value>(value),
            ) {
                (Ok(streamed), Ok(final_args)) if streamed == final_args => Ok(()),
                _ => Err(LlmError::Protocol("inconsistent argument snapshot")),
            };
        };
        args(out, id, delta);
        seen.push_str(delta);
        Ok(())
    }
}

impl Decoder for Responses {
    fn decode(
        &mut self,
        kind: &str,
        v: &Value,
        out: &mut Vec<UnifiedEvent>,
    ) -> Result<(), LlmError> {
        match kind {
            "response.created" => {
                if self.created {
                    return Err(LlmError::Protocol("duplicate response.created"));
                }
                self.created = true;
                self.response_id = v["response"]["id"].as_str().map(str::to_owned);
            }
            "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
                text(out, field(v, "delta")?, true)
            }
            "response.output_text.delta" => text(out, field(v, "delta")?, false),
            "response.output_item.added" | "response.output_item.done" => {
                self.item(&v["item"], v["output_index"].as_u64(), out)?
            }
            "response.function_call_arguments.delta" | "response.function_call_arguments.done" => {
                let id = self.id(v)?.to_owned();
                let done = kind.ends_with(".done");
                self.arguments(
                    &id,
                    field(v, if done { "arguments" } else { "delta" })?,
                    done,
                    out,
                )?;
            }
            "response.completed" | "response.incomplete" => {
                let response = &v["response"];
                if let Some(items) = response["output"].as_array() {
                    for item in items {
                        self.item(item, None, out)?;
                    }
                }
                let stop = response["incomplete_details"]["reason"]
                    .as_str()
                    .or_else(|| response["status"].as_str())
                    .unwrap_or_else(|| kind.trim_start_matches("response."));
                out.push(UnifiedEvent::TurnCompleted {
                    response_id: response["id"]
                        .as_str()
                        .map(str::to_owned)
                        .or_else(|| self.response_id.take())
                        .map(Into::into),
                    usage: openai_usage(&response["usage"]),
                    stop_reason: stop.into(),
                });
            }
            _ => {}
        }
        Ok(())
    }
}
