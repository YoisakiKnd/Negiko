//! Reconcile streamed argument deltas with execution events. Some extensions
//! only produce the latter. Never replay a whole input after streaming it.
use crate::{cli_host::Host, sandbox};
use cap_std::fs::Dir;
use negiko_protocol::{FileLocation, ToolStatus, UnifiedEvent as Event};
use serde_json::Value;
use similar::TextDiff;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

#[derive(Default)]
struct Call {
    args_emitted: bool,
    locations: Vec<FileLocation>,
    before: Option<(PathBuf, String)>,
}
#[derive(Default)]
pub(super) struct Tools {
    indexes: HashMap<u64, String>,
    calls: HashMap<String, Call>,
}
fn snapshot(cwd: &Path, path: &str) -> Option<(PathBuf, String)> {
    let relative = sandbox::relative(cwd, path).ok()?;
    let root = Dir::open_ambient_dir(cwd, cap_std::ambient_authority()).ok()?;
    let text = match sandbox::read(&root, relative).ok()? {
        None => String::new(),
        Some((_, true)) => return None,
        Some((text, false)) => text,
    };
    Some((relative.into(), text))
}
impl Tools {
    fn start(&mut self, host: &Host, id: &str, name: &str, args: Option<&Value>) {
        let call = self.calls.entry(id.into()).or_insert_with(|| {
            host.event(Event::ToolCallStarted {
                call_id: id.into(),
                name: name.into(),
                title: None,
            });
            Call::default()
        });
        let Some(args) = args.filter(|a| !a.is_null()) else {
            return;
        };
        if !call.args_emitted {
            host.event(Event::ToolCallArgsDelta {
                call_id: id.into(),
                args_chunk: args.to_string(),
            });
            call.args_emitted = true;
        }
        if let Some(path) = args["path"].as_str().or_else(|| args["file_path"].as_str()) {
            call.locations = vec![FileLocation {
                path: host.cwd.join(path).to_string_lossy().into_owned(),
                line: args["offset"]
                    .as_u64()
                    .or_else(|| args["line"].as_u64())
                    .and_then(|v| v.try_into().ok()),
                column: None,
            }];
            if matches!(name, "write" | "edit") && call.before.is_none() {
                call.before = snapshot(&host.cwd, path);
            }
        }
    }
    pub fn delta(&mut self, host: &Host, update: &Value) {
        let Some(index) = update["contentIndex"].as_u64() else {
            return;
        };
        match update["type"].as_str() {
            Some("toolcall_start") => {
                if let Some(id) = update["id"].as_str() {
                    self.indexes.insert(index, id.into());
                    self.start(
                        host,
                        id,
                        update["toolName"].as_str().unwrap_or("tool"),
                        None,
                    );
                }
            }
            Some("toolcall_delta") => {
                if let Some(id) = self.indexes.get(&index)
                    && let Some(call) = self.calls.get_mut(id)
                    && let Some(delta) = update["delta"].as_str().filter(|s| !s.is_empty())
                {
                    host.event(Event::ToolCallArgsDelta {
                        call_id: id.clone(),
                        args_chunk: delta.into(),
                    });
                    call.args_emitted = true;
                }
            }
            Some("toolcall_end") => {
                self.indexes.remove(&index);
                let tool = &update["toolCall"];
                if let Some(id) = tool["id"].as_str() {
                    self.start(
                        host,
                        id,
                        tool["name"].as_str().unwrap_or("tool"),
                        tool.get("arguments"),
                    );
                }
            }
            _ => {}
        }
    }
    pub fn execution(&mut self, host: &Host, event: &Value) {
        let Some(id) = event["toolCallId"].as_str() else {
            return;
        };
        self.start(
            host,
            id,
            event["toolName"].as_str().unwrap_or("tool"),
            event.get("args"),
        );
        let finished = event["type"] == "tool_execution_end";
        let call = &self.calls[id];
        let result = if finished {
            &event["result"]
        } else {
            &event["partialResult"]
        };
        let output_preview = result["content"]
            .as_array()
            .and_then(|items| items.iter().find_map(|c| c["text"].as_str()))
            .map(|s| s.chars().take(4096).collect());
        let status = if !finished {
            ToolStatus::Running
        } else if event["isError"] == true {
            ToolStatus::Failed
        } else {
            ToolStatus::Completed
        };
        host.event(Event::ToolCallStatus {
            call_id: id.into(),
            status,
            output_preview,
            locations: call.locations.clone(),
        });
        if finished {
            let removed = self.calls.remove(id);
            let emitted_snapshot = if let Some((path, old)) =
                removed.as_ref().and_then(|c| c.before.as_ref())
                && let Some(label) = path.to_str()
                && let Some((_, new)) = snapshot(&host.cwd, label)
                && old != &new
            {
                let unified_diff = TextDiff::from_lines(old, &new)
                    .unified_diff()
                    .header(&format!("a/{label}"), &format!("b/{label}"))
                    .to_string();
                host.event(Event::DiffGenerated {
                    call_id: id.into(),
                    path: host.cwd.join(path).to_string_lossy().into_owned(),
                    unified_diff,
                });
                true
            } else {
                false
            };
            if !emitted_snapshot
                && let Some(diff) = result["details"]["diff"].as_str().filter(|s| !s.is_empty())
                && let Some(loc) = removed.and_then(|c| c.locations.into_iter().next())
            {
                host.event(Event::DiffGenerated {
                    call_id: id.into(),
                    path: loc.path,
                    unified_diff: diff.to_owned(),
                });
            }
        }
    }
}
