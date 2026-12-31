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
    let stats = crate::TokenSavingsLedger::default();
    let mut observations = HashMap::new();
    let mut has_duplicates = false;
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
                    let started = std::time::Instant::now();
                    let observation = observations.entry((mi, bi)).or_insert((
                        "tool",
                        estimate_tokens(content),
                        false,
                        0,
                    ));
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
                            observation.0 = "read_file";
                            observation.2 = read.render(&mut files, content);
                            observation.3 = started.elapsed().as_micros() as u64;
                            has_duplicates |= observation.2;
                            reads.push(read);
                            continue;
                        }
                        "run_command" | "bash" => (args["command"].as_str(), 4096),
                        "list_files" | "ls" | "find" => (Some("ls"), 2048),
                        n if n.starts_with("mcp") => (None, 4096),
                        _ => continue,
                    };
                    observation.0 = if name.starts_with("mcp") {
                        "mcp"
                    } else {
                        crate::command_source(cmd.0)
                    };
                    let out = compress_command_output(cmd.0, content, cmd.1);
                    observation.3 = started.elapsed().as_micros() as u64;
                    if out.saved_tokens() > 0 {
                        *content = out.text;
                    }
                }
                _ => {}
            }
        }
    }
    if EpochCompactor::default().compact(messages) > 0 && has_duplicates {
        // An archive may have removed the target of a pointer. Rebase reads
        // on the first surviving occurrence, never on a stub or an outline hash.
        let mut retained = SessionFileTracker::default();
        for observation in observations.values_mut() {
            observation.2 = false;
        }
        for read in reads {
            if let ContentBlock::ToolResult { content, .. } =
                &mut messages[read.message].blocks[read.block]
                && !content.starts_with("[archived tool output")
            {
                let started = std::time::Instant::now();
                let obs = observations.get_mut(&(read.message, read.block)).unwrap();
                obs.2 = read.render(&mut retained, content);
                obs.3 += started.elapsed().as_micros() as u64;
            }
        }
    }
    for (mi, m) in messages.iter().enumerate() {
        for (bi, block) in m.blocks.iter().enumerate() {
            if let ContentBlock::ToolResult { content, .. } = block {
                let (source, raw, hit, us) = observations[&(mi, bi)];
                stats.record_source(source, raw, estimate_tokens(content), hit, us);
            }
        }
    }
    stats.snapshot()
}
