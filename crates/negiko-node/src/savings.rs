//! Only counters and fixed source labels are persisted. Never save prompts, paths or hashes.
use anyhow::Result;
use negiko_protocol::ControlOp as Op;
use negiko_toksave::{
    TokenSavingsLedger as Ledger, TokenSavingsSnapshot as Snapshot, compress_command_output,
};
use std::{
    collections::HashMap,
    fs::{self, File},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Instant,
};
use uuid::Uuid;

pub fn cumulative(dir: &Path) -> Result<Snapshot> {
    match fs::read(dir.join("toksave_ledger.json")) {
        Ok(data) => Ok(serde_json::from_slice(&data)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Snapshot::default()),
        Err(e) => Err(e.into()),
    }
}
/// Lock a separate, stable inode: a daemon and multiple wrappers may be
/// updating the same file. Readers see either complete version after rename.
pub fn append(dir: &Path, delta: Snapshot) -> Result<()> {
    write_ledger(dir, Some(delta))
}
fn write_ledger(dir: &Path, delta: Option<Snapshot>) -> Result<()> {
    fs::create_dir_all(dir)?;
    let lock = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("toksave_ledger.lock"))?;
    lock.lock()?;
    let ledger = Ledger::default();
    if let Some(delta) = delta {
        ledger.merge(cumulative(dir)?);
        ledger.merge(delta);
    }
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer_pretty(&mut temp, &ledger.snapshot())?;
    temp.persist(dir.join("toksave_ledger.json"))?;
    Ok(())
}

#[derive(Default)]
pub(crate) struct Savings {
    dir: Option<PathBuf>,
    total: Ledger,
    sessions: Mutex<HashMap<Uuid, Ledger>>,
    // Retire pending writes as a unit on reset, including detached ACP updates.
    generation: Arc<Mutex<u64>>,
    writer: Arc<Mutex<()>>,
}
impl Savings {
    pub fn new(dir: Option<PathBuf>) -> Self {
        let state = Self {
            dir,
            ..Self::default()
        };
        if let Some(dir) = &state.dir
            && let Ok(saved) = cumulative(dir)
        {
            state.total.merge(saved);
        }
        state
    }
    pub async fn reset(self: &Arc<Self>) -> Result<Snapshot> {
        let state = self.clone();
        tokio::task::spawn_blocking(move || {
            let _writer = state.writer.lock().unwrap();
            if let Some(dir) = &state.dir {
                write_ledger(dir, None)?;
            }
            let mut generation = state.generation.lock().unwrap();
            *generation += 1;
            state.total.reset();
            state.sessions.lock().unwrap().clear();
            Ok(Snapshot::default())
        })
        .await?
    }
    pub fn snapshot(&self, id: Option<Uuid>) -> Snapshot {
        match id {
            Some(id) => self
                .sessions
                .lock()
                .unwrap()
                .get(&id)
                .map(Ledger::snapshot)
                .unwrap_or_default(),
            None => self.total.snapshot(),
        }
    }
    pub async fn record(&self, id: Option<Uuid>, delta: Snapshot) {
        if let Some(write) = self.update(id, delta) {
            let _ = write.await;
        }
    }
    pub fn record_external(&self, id: Uuid, delta: Snapshot) {
        drop(self.update(Some(id), delta));
    }
    fn update(&self, id: Option<Uuid>, delta: Snapshot) -> Option<tokio::task::JoinHandle<()>> {
        if delta == Snapshot::default() {
            return None;
        }
        let epoch = self.generation.lock().unwrap();
        self.total.merge(delta.clone());
        if let Some(id) = id {
            let mut sessions = self.sessions.lock().unwrap();
            if sessions.len() >= 1024
                && !sessions.contains_key(&id)
                && let Some(old) = sessions.keys().next().copied()
            {
                sessions.remove(&old);
            }
            sessions.entry(id).or_default().merge(delta.clone());
        }
        let dir = self.dir.clone()?;
        let current = *epoch;
        let generation = self.generation.clone();
        let writer = self.writer.clone();
        Some(tokio::task::spawn_blocking(move || {
            let _writer = writer.lock().unwrap();
            if *generation.lock().unwrap() != current {
                return;
            }
            if let Err(e) = append(&dir, delta) {
                eprintln!("toksave ledger: {e}");
            }
        }))
    }
    pub async fn compress(&self, cmd: Option<&str>, raw: &str) -> String {
        if raw.is_empty() {
            return String::new();
        }
        let started = Instant::now();
        let out = compress_command_output(cmd, raw, 4096);
        let ledger = Ledger::default();
        ledger.record_source(
            negiko_toksave::command_source(cmd),
            out.raw_tokens,
            out.compressed_tokens,
            false,
            started.elapsed().as_micros() as u64,
        );
        self.record(None, ledger.snapshot()).await;
        out.text
    }
}

/// Run only local string transforms; never execute the target or debit live savings.
pub(crate) fn preview_compress(
    kind: &str,
    target: &str,
    content: &str,
    budget: Option<u32>,
) -> Result<Op> {
    let start = Instant::now();
    let budget = u64::from(budget.unwrap_or(4096));
    let compressed = match kind {
        "cli" => compress_command_output(Some(target), content, budget).text,
        "diff" => compress_command_output(Some("git diff"), content, budget).text,
        "file" => {
            let map = negiko_toksave::skeletonize_code(target, content, 260);
            let shorter = if map.len() < content.len() {
                &map
            } else {
                content
            };
            if negiko_toksave::estimate_tokens(shorter) > budget {
                negiko_toksave::cli_compressor::window(shorter, budget)
            } else {
                shorter.into()
            }
        }
        _ => anyhow::bail!("expected cli, file or diff"),
    };
    let raw_tokens = negiko_toksave::estimate_tokens(content);
    let compressed_tokens = negiko_toksave::estimate_tokens(&compressed);
    Ok(Op::TokenPreviewCompressed {
        compressed,
        raw_tokens,
        compressed_tokens,
        saved_tokens: raw_tokens.saturating_sub(compressed_tokens),
        duration_us: start.elapsed().as_micros() as u64,
    })
}

/// External agents own their prompts. Dehydrate the UI preview only; never
/// report that as provider savings or alter ACP's exact file protocol.
pub(crate) fn preview(text: &str) -> String {
    compress_command_output(None, text, 1024)
        .text
        .chars()
        .take(4096)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn reset_retires_sessions_and_pending_writes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let savings = Arc::new(Savings::new(Some(dir.path().into())));
        savings
            .compress(
                Some("cargo test -- secret"),
                &"test foo ... ok\n".repeat(50),
            )
            .await;
        let id = Uuid::new_v4();
        let delta = savings.snapshot(None);
        assert_eq!(delta.by_source[0].source, "cargo test");
        assert!(!serde_json::to_string(&delta)?.contains("secret"));
        let write = savings.update(Some(id), delta).unwrap();
        assert_eq!(savings.snapshot(Some(id)).recent.len(), 1);
        savings.reset().await?;
        write.await?;
        assert_eq!(savings.snapshot(Some(id)), Snapshot::default());
        assert_eq!(savings.snapshot(None), Snapshot::default());
        assert_eq!(cumulative(dir.path())?, Snapshot::default());
        Ok(())
    }
}
