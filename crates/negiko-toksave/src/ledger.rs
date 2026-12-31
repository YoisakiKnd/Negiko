use crate::TokenSavingsSnapshot as Snapshot;
use negiko_protocol::{TokenSavingsBySource as Source, TokenSavingsEvent as Event};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

/// Never store command arguments, file paths, or model-provided tool names.
pub fn command_source(command: Option<&str>) -> &'static str {
    let mut words = command.unwrap_or_default().split_whitespace();
    let program = words
        .next()
        .unwrap_or_default()
        .rsplit('/')
        .next()
        .unwrap_or_default();
    match (program, words.next()) {
        ("cargo", Some("test")) => "cargo test",
        ("cargo", Some("build")) => "cargo build",
        ("cargo", Some("check")) => "cargo check",
        ("cargo", Some("clippy")) => "cargo clippy",
        ("git", Some("diff")) => "git diff",
        ("git", Some("log")) => "git log",
        ("git", Some("status")) => "git status",
        ("go", Some("test")) => "go test",
        ("rg" | "grep" | "find" | "ls", _) => "search",
        ("pytest" | "jest" | "vitest", _) => "tests",
        _ => "cli",
    }
}

#[derive(Default, Debug)]
struct Totals {
    snapshot: Snapshot,
    // Don't repeatedly round down the running mean.
    elapsed: HashMap<String, u128>,
}
#[derive(Default, Debug)]
pub struct TokenSavingsLedger(Mutex<Totals>);
impl TokenSavingsLedger {
    pub fn record_tool(&self, raw: u64, compressed: u64, dedup: bool) {
        self.record_source("tool", raw, compressed, dedup, 0)
    }
    pub fn record_source(
        &self,
        source: &str,
        raw: u64,
        compressed: u64,
        dedup: bool,
        duration_us: u64,
    ) {
        let saved = raw.saturating_sub(compressed);
        let mut delta = if source == "lazy_schema" {
            Snapshot {
                lazy_schema_saved_tokens: saved,
                ..Default::default()
            }
        } else {
            Snapshot {
                raw_tool_tokens: raw,
                compressed_tool_tokens: compressed,
                saved_tool_tokens: saved,
                dedup_hits: dedup.into(),
                ..Snapshot::default()
            }
        };
        delta.by_source.push(Source {
            source: source.into(),
            calls: 1,
            raw_tokens: raw,
            compressed_tokens: compressed,
            saved_tokens: saved,
            avg_time_us: duration_us,
        });
        delta.recent.push(Event {
            timestamp_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64,
            source: source.into(),
            raw_tokens: raw,
            compressed_tokens: compressed,
            saved_tokens: saved,
            duration_us,
            dedup_hit: dedup,
        });
        self.merge(delta);
    }
    pub fn merge(&self, delta: Snapshot) {
        let mut totals = self.0.lock().unwrap();
        let Totals {
            snapshot: s,
            elapsed,
        } = &mut *totals;
        macro_rules! add {
            ($($field:ident),*) => {
                $(s.$field = s.$field.saturating_add(delta.$field);)*
            };
        }
        add!(
            raw_tool_tokens,
            compressed_tool_tokens,
            saved_tool_tokens,
            dedup_hits,
            lazy_schema_saved_tokens,
            provider_cache_read_tokens,
            provider_cache_write_tokens,
            provider_uncached_input_tokens
        );
        for row in delta.by_source {
            let total = elapsed.entry(row.source.clone()).or_default();
            *total = total.saturating_add(u128::from(row.calls) * u128::from(row.avg_time_us));
            if let Some(old) = s.by_source.iter_mut().find(|a| a.source == row.source) {
                old.calls = old.calls.saturating_add(row.calls);
                old.raw_tokens = old.raw_tokens.saturating_add(row.raw_tokens);
                old.compressed_tokens = old.compressed_tokens.saturating_add(row.compressed_tokens);
                old.saved_tokens = old.saved_tokens.saturating_add(row.saved_tokens);
                old.avg_time_us =
                    (*total / u128::from(old.calls.max(1))).min(u64::MAX.into()) as u64;
            } else {
                s.by_source.push(row);
            }
        }
        s.by_source.sort_by(|a, b| {
            b.saved_tokens
                .cmp(&a.saved_tokens)
                .then(a.source.cmp(&b.source))
        });
        if !delta.recent.is_empty() {
            s.recent.splice(..0, delta.recent);
            s.recent.sort_by_key(|e| std::cmp::Reverse(e.timestamp_ms));
            s.recent.truncate(50);
        }
    }
    pub fn snapshot(&self) -> Snapshot {
        self.0.lock().unwrap().snapshot.clone()
    }
    pub fn reset(&self) {
        *self.0.lock().unwrap() = Totals::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_ranked_and_reset() {
        let ledger = TokenSavingsLedger::default();
        for n in 0..60 {
            ledger.record_source("read_file", 10, 9, n == 59, n);
        }
        ledger.record_source("git diff", 200, 40, false, 12);
        let s = ledger.snapshot();
        assert_eq!(s.by_source[0].source, "git diff");
        assert_eq!(s.by_source[1].calls, 60);
        assert_eq!(s.by_source[1].avg_time_us, 29);
        assert_eq!(s.recent.len(), 50);
        assert!(s.recent[1].dedup_hit);
        assert_eq!(s.recent[49].duration_us, 11);
        ledger.reset();
        assert_eq!(ledger.snapshot(), Snapshot::default());
        assert_eq!(
            serde_json::from_str::<Snapshot>("{}").unwrap(),
            Snapshot::default()
        );
    }
}
