//! Only aggregate counters are persisted. Never save prompts, paths or hashes.
use anyhow::Result;
use negiko_toksave::{
    TokenSavingsLedger as Ledger, TokenSavingsSnapshot as Snapshot, compress_command_output,
};
use std::{
    collections::HashMap,
    fs::{self, File},
    path::{Path, PathBuf},
    sync::Mutex,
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
    fs::create_dir_all(dir)?;
    let lock = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("toksave_ledger.lock"))?;
    lock.lock()?;
    let ledger = Ledger::default();
    ledger.merge(cumulative(dir)?);
    ledger.merge(delta);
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
}
impl Savings {
    pub fn new(dir: Option<PathBuf>) -> Self {
        Self {
            dir,
            ..Self::default()
        }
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
        self.total.merge(delta);
        if let Some(id) = id {
            let mut sessions = self.sessions.lock().unwrap();
            if sessions.len() >= 1024
                && !sessions.contains_key(&id)
                && let Some(old) = sessions.keys().next().copied()
            {
                sessions.remove(&old);
            }
            sessions.entry(id).or_default().merge(delta);
        }
        let dir = self.dir.clone()?;
        Some(tokio::task::spawn_blocking(move || {
            if let Err(e) = append(&dir, delta) {
                eprintln!("toksave ledger: {e}");
            }
        }))
    }
    pub async fn compress(&self, cmd: Option<&str>, raw: &str) -> String {
        let out = compress_command_output(cmd, raw, 4096);
        let ledger = Ledger::default();
        ledger.record_tool(out.raw_tokens, out.compressed_tokens, false);
        self.record(None, ledger.snapshot()).await;
        out.text
    }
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
