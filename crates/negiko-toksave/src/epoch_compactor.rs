use crate::estimate_tokens;
use negiko_protocol::{CanonicalMessage, ContentBlock, Role};

pub struct EpochCompactor {
    pub keep_recent_turns: usize,
    pub high_watermark: u64,
}
impl Default for EpochCompactor {
    fn default() -> Self {
        Self {
            keep_recent_turns: 6,
            high_watermark: 32_000,
        }
    }
}

// Assistant messages delimit provider turns. Multiple parallel tool results
// belong to the same turn, even when encoded as user messages.
pub(crate) fn turns(messages: &[CanonicalMessage]) -> Vec<usize> {
    let mut turn = 0usize;
    messages
        .iter()
        .map(|m| {
            if m.role == Role::Assistant {
                turn += 1;
            }
            turn.max(1)
        })
        .collect()
}
impl EpochCompactor {
    /// Reconstruct completed epochs from the immutable transcript. Only a
    /// full batch is archived: crossing the recent boundary alone is a no-op.
    pub fn compact(&self, messages: &mut [CanonicalMessage]) -> u64 {
        let turns = turns(messages);
        let cutoff = turns
            .last()
            .copied()
            .unwrap_or_default()
            .saturating_sub(self.keep_recent_turns);
        let mut pending = 0;
        let mut through = 0;
        for (index, (m, &turn)) in messages.iter().zip(&turns).enumerate() {
            if turn > cutoff {
                break;
            }
            for block in &m.blocks {
                if let ContentBlock::ToolResult { content, .. } = block
                    && !content.starts_with("[archived tool output")
                {
                    let n = estimate_tokens(content);
                    if n >= 128 {
                        pending += n;
                    }
                }
            }
            if pending > self.high_watermark && turns.get(index + 1) != Some(&turn) {
                through = turn;
                pending = 0;
            }
        }
        let mut saved = 0;
        for (m, turn) in messages.iter_mut().zip(turns) {
            if turn > through {
                break;
            }
            for block in &mut m.blocks {
                if let ContentBlock::ToolResult { content, .. } = block
                    && !content.starts_with("[archived tool output")
                {
                    let n = estimate_tokens(content);
                    if n < 128 {
                        continue;
                    }
                    let summary = content.lines().find(|s| !s.trim().is_empty()).unwrap_or("");
                    let summary = &summary[..summary.floor_char_boundary(120)];
                    let stub = format!(
                        "[archived tool output from turn #{turn}: {summary} ({} lines)]",
                        content.lines().count()
                    );
                    let cost = estimate_tokens(&stub);
                    if cost < n {
                        saved += n - cost;
                        *content = stub;
                    }
                }
            }
        }
        saved
    }
}
