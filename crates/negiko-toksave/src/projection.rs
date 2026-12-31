//! Project a model-facing transcript. Replaying from the beginning means
//! forks, edits and restarts cannot reference reads from another history.
use crate::{
    SessionFileTracker, TokenSavingsSnapshot, compress_command_output,
    epoch_compactor::{EpochCompactor, turns},
    estimate_tokens, skeletonize_code,
};
use negiko_protocol::{CanonicalMessage, ContentBlock};
use serde_json::Value;
use std::collections::HashMap;

struct Read {
    path: String,
    range: String,
    force: bool,
    original: String,
    turn: u64,
    message: usize,
    block: usize,
}
impl Read {
    fn render(&self, files: &mut SessionFileTracker, content: &mut String) -> bool {
        let result = files.read(
            &self.path,
            &self.range,
            &self.original,
            self.turn,
            self.force,
        );
        let hit = result != self.original;
        let result = if !hit && !self.force && self.range.is_empty() {
            skeletonize_code(&self.path, &self.original, 260)
        } else {
            result
        };
        if estimate_tokens(&result) < estimate_tokens(&self.original) {
            *content = result;
            hit
        } else {
            content.clone_from(&self.original);
            false
        }
    }
}

pub fn project_observations(messages: &mut [CanonicalMessage]) -> TokenSavingsSnapshot {
    let mut files = SessionFileTracker::default();
    let mut calls = HashMap::new();
    let mut reads = Vec::new();
    let mut stats = TokenSavingsSnapshot::default();
    let turns = turns(messages);
    for (mi, msg) in messages.iter_mut().enumerate() {
        for (bi, block) in msg.blocks.iter_mut().enumerate() {
            match block {
                ContentBlock::ToolUse {
                    call_id,
                    name,
                    input_json,
                } => {
                    let args: Value = serde_json::from_str(input_json).unwrap_or_default();
                    calls.insert(call_id.clone(), (name.clone(), args));
                }
                ContentBlock::ToolResult {
                    call_id,
                    content,
                    is_error,
                } => {
                    stats.raw_tool_tokens += estimate_tokens(content);
                    let Some((name, args)) = calls.remove(call_id) else {
                        continue;
                    };
                    if *is_error {
                        continue;
                    }
                    let cmd = match name.as_str() {
                        "read_file" | "read" => {
                            let Some(path) =
                                args["path"].as_str().or_else(|| args["file_path"].as_str())
                            else {
                                continue;
                            };
                            let bounds = [
                                "line_start",
                                "line_end",
                                "start_line",
                                "end_line",
                                "offset",
                                "limit",
                            ]
                            .map(|k| &args[k]);
                            let range = if bounds.iter().any(|v| !v.is_null()) {
                                serde_json::to_string(&bounds).unwrap()
                            } else {
                                String::new()
                            };
                            let read = Read {
                                path: path.into(),
                                range,
                                force: args["force_full"] == true,
                                original: std::mem::take(content),
                                turn: turns[mi] as u64,
                                message: mi,
                                block: bi,
                            };
                            stats.dedup_hits += u32::from(read.render(&mut files, content));
                            reads.push(read);
                            continue;
                        }
                        "run_command" | "bash" => (args["command"].as_str(), 4096),
                        "list_files" | "ls" | "find" => (Some("ls"), 2048),
                        n if n.starts_with("mcp") => (None, 4096),
                        _ => continue,
                    };
                    let out = compress_command_output(cmd.0, content, cmd.1);
                    if out.saved_tokens() > 0 {
                        *content = out.text;
                    }
                }
                _ => {}
            }
        }
    }
    if EpochCompactor::default().compact(messages) > 0 && stats.dedup_hits > 0 {
        // An archive may have removed the target of a pointer. Rebase reads
        // on the first surviving occurrence, never on a stub or an outline hash.
        let mut retained = SessionFileTracker::default();
        stats.dedup_hits = 0;
        for read in reads {
            if let ContentBlock::ToolResult { content, .. } =
                &mut messages[read.message].blocks[read.block]
                && !content.starts_with("[archived tool output")
            {
                stats.dedup_hits += u32::from(read.render(&mut retained, content));
            }
        }
    }
    for block in messages.iter().flat_map(|m| &m.blocks) {
        if let ContentBlock::ToolResult { content, .. } = block {
            stats.compressed_tool_tokens += estimate_tokens(content);
        }
    }
    stats.saved_tool_tokens = stats
        .raw_tool_tokens
        .saturating_sub(stats.compressed_tool_tokens);
    stats
}
