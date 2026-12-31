use crate::TokenSavingsSnapshot as Snapshot;
use std::sync::Mutex;

#[derive(Default, Debug)]
pub struct TokenSavingsLedger(Mutex<Snapshot>);
impl TokenSavingsLedger {
    pub fn record_tool(&self, raw: u64, compressed: u64, dedup: bool) {
        self.merge(Snapshot {
            raw_tool_tokens: raw,
            compressed_tool_tokens: compressed,
            saved_tool_tokens: raw.saturating_sub(compressed),
            dedup_hits: dedup.into(),
            ..Snapshot::default()
        });
    }
    pub fn merge(&self, delta: Snapshot) {
        let mut s = self.0.lock().unwrap();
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
    }
    pub fn snapshot(&self) -> Snapshot {
        *self.0.lock().unwrap()
    }
}
