use crate::{ToolSpec, estimate_json_tokens};
use negiko_protocol::{CanonicalMessage, ContentBlock};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub fn canonicalize_json_keys(value: &Value) -> Value {
    let mut sorted = value.clone();
    sorted.sort_all_objects();
    sorted
}

fn group(name: &str) -> String {
    if let Some(mcp) = name
        .strip_prefix("mcp__")
        .or_else(|| name.strip_prefix("mcp:"))
    {
        return format!(
            "mcp:{}",
            mcp.split("__")
                .next()
                .unwrap_or(mcp)
                .split(':')
                .next()
                .unwrap_or(mcp)
        );
    }
    for group in ["web", "browser", "computer", "memory"] {
        if name == group
            || name
                .strip_prefix(group)
                .is_some_and(|s| s.starts_with(['_', '.']))
        {
            return group.into();
        }
    }
    "core_workspace".into()
}
fn priority(group: &str) -> u8 {
    match group {
        "core_workspace" => 0,
        "web" => 1,
        "browser" => 2,
        "computer" => 3,
        _ => 4,
    }
}
pub fn tool_priority(name: &str) -> u8 {
    priority(&group(name))
}
pub fn canonicalize_tools(tools: &mut [ToolSpec]) {
    for tool in tools.iter_mut() {
        tool.parameters.sort_all_objects()
    }
    tools.sort_by_cached_key(|t| (priority(&group(&t.name)), t.name.clone()));
}

/// The meta-tool is immutable, including its group list. Activated batches
/// only append, even if a lower-priority group was activated first.
pub struct LazyToolRegistry {
    visible: Vec<ToolSpec>,
    inactive: BTreeMap<String, Vec<ToolSpec>>,
    full_tokens: u64,
}
impl LazyToolRegistry {
    pub fn new(tools: Vec<ToolSpec>) -> Self {
        Self::grouped(tools.into_iter().map(|t| (group(&t.name), t)))
    }
    pub fn grouped(tools: impl IntoIterator<Item = (String, ToolSpec)>) -> Self {
        let mut groups = BTreeMap::<String, Vec<ToolSpec>>::new();
        let mut full_tokens = 0;
        for (group, t) in tools {
            full_tokens += estimate_json_tokens(&json!(t));
            groups.entry(group).or_default().push(t);
        }
        for tools in groups.values_mut() {
            canonicalize_tools(tools)
        }
        let mut visible = groups.remove("core_workspace").unwrap_or_default();
        if !groups.is_empty() {
            visible.push(ToolSpec {
                name: "activate_tool_group".into(),
                description: "Enable a tool group for this session.".into(),
                parameters: json!({
                    "type":"object",
                    "properties":{"group":{"type":"string","enum":groups.keys().collect::<Vec<_>>() }},
                    "required":["group"]
                }),
            });
        }
        Self {
            visible,
            inactive: groups,
            full_tokens,
        }
    }
    pub fn tools(&self) -> &[ToolSpec] {
        &self.visible
    }
    pub fn activate(&mut self, group: &str) -> bool {
        if let Some(batch) = self.inactive.remove(group) {
            self.visible.extend(batch);
            true
        } else {
            false
        }
    }
    pub fn saved_tokens(&self) -> u64 {
        self.full_tokens.saturating_sub(
            self.visible
                .iter()
                .map(|t| estimate_json_tokens(&json!(t)))
                .sum(),
        )
    }
}

/// Hosts that can acknowledge activation opt in by including the reserved
/// meta-tool alongside the full catalog. Reconstruct the append order from
/// successful calls so a reconnect doesn't reorder or leak session state.
pub fn project_tools(
    mut tools: Vec<ToolSpec>,
    messages: &[CanonicalMessage],
) -> (Vec<ToolSpec>, u64) {
    const ACTIVATE: &str = "activate_tool_group";
    // Explicit markers opt this Bot into the respective built-in catalogs.
    // Keep the schemas out of the prompt until activation is acknowledged.
    let browser = tools.iter().any(|t| t.name == "browser");
    if browser {
        tools.retain(|t| group(&t.name) != "browser");
        tools.extend(negiko_protocol::browser_tools());
    }
    let computer = tools.iter().any(|t| t.name == "computer");
    if computer {
        tools.retain(|t| group(&t.name) != "computer");
        tools.extend(negiko_protocol::computer_tools());
    }
    let memory = tools.iter().any(|t| t.name == "memory");
    if memory {
        tools.retain(|t| group(&t.name) != "memory");
        tools.extend(negiko_protocol::memory_tools());
    }
    if !computer && !browser && !memory && !tools.iter().any(|t| t.name == ACTIVATE) {
        return (tools, 0);
    }
    tools.retain(|t| t.name != ACTIVATE);
    let mut registry = LazyToolRegistry::new(tools);
    let mut pending = BTreeMap::new();
    for block in messages.iter().flat_map(|m| &m.blocks) {
        match block {
            ContentBlock::ToolUse {
                name,
                input_json,
                call_id,
            } if name == ACTIVATE => {
                if let Ok(args) = serde_json::from_str::<Value>(input_json)
                    && let Some(group) = args["group"].as_str()
                {
                    pending.insert(call_id, group.to_owned());
                }
            }
            ContentBlock::ToolResult {
                call_id, is_error, ..
            } => {
                if let Some(group) = pending.remove(call_id)
                    && !is_error
                {
                    registry.activate(&group);
                }
            }
            _ => {}
        }
    }
    let saved = registry.saved_tokens();
    (registry.visible, saved)
}
