use anyhow::{Context, Result, ensure};
use negiko_protocol::{ControlOp as Op, StudioSessionRecord as Record};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
};

/// A single atomic JSON object. The newline before the turns field makes
/// summaries independently readable without maintaining a separate index.
fn summary(path: &Path) -> Result<Record> {
    let mut buf = Vec::new();
    BufReader::new(fs::File::open(path)?.take(Record::MAX_SUMMARY as u64 + 1))
        .read_until(b'\n', &mut buf)?;
    ensure!(buf.pop() == Some(b'\n'), "invalid studio summary");
    buf.push(b'}');
    Ok(serde_json::from_slice(&buf)?)
}

pub(super) fn dispatch(directory: &Path, op: Op) -> Result<Op> {
    let dir = directory.join("studio_sessions");
    fs::create_dir_all(&dir)?;
    ensure!(!dir.is_symlink(), "invalid session directory");
    let path = |id: &str| -> Result<_> {
        ensure!(Record::valid_id(id), "invalid studio session ID");
        let path = dir.join(format!("{id}.json"));
        ensure!(!path.is_symlink(), "invalid studio file");
        Ok(path)
    };
    Ok(match op {
        Op::LocalStudioSessionsList => {
            let mut sessions = vec![];
            for entry in fs::read_dir(&dir)? {
                let entry = entry?;
                let file = entry.path();
                if entry.file_type()?.is_file()
                    && file.extension().is_some_and(|s| s == "json")
                    && let Ok(record) = summary(&file)
                {
                    sessions.push(record);
                }
            }
            sessions.sort_by_key(|r| std::cmp::Reverse(r.updated_at_ms));
            Op::LocalStudioSessions { sessions }
        }
        Op::LocalStudioSessionGet { id } => {
            let file = fs::File::open(path(&id)?).context("studio session not found")?;
            ensure!(
                file.metadata()?.len() <= Record::MAX_BYTES as u64,
                "studio session too large"
            );
            Op::LocalStudioSession {
                session: serde_json::from_reader(BufReader::new(file))?,
            }
        }
        Op::LocalStudioSessionUpsert { session } => {
            let (record, turns) = session.into_parts().map_err(anyhow::Error::msg)?;
            let mut bytes = serde_json::to_vec(&record)?;
            ensure!(bytes.pop() == Some(b'}'), "invalid summary");
            bytes.extend_from_slice(b"\n,\"turns\":");
            serde_json::to_writer(&mut bytes, &turns)?;
            bytes.push(b'}');
            let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
            tmp.write_all(&bytes)?;
            tmp.as_file().sync_all()?;
            tmp.persist(path(&record.id)?)?;
            Op::Ack
        }
        Op::LocalStudioSessionDelete { id } => {
            fs::remove_file(path(&id)?)?;
            Op::Ack
        }
        _ => anyhow::bail!("not a studio operation"),
    })
}
