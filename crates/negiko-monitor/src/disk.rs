//! Bounded volume metadata selection using `negiko_term::resources::Budget`.
use negiko_term::resources::{Budget, Kind, Tracked};
use std::{ffi::OsStr, path::Path, sync::Arc};

#[cfg(target_os = "macos")]
pub(super) const MOUNTS: usize = 80;
#[cfg(not(target_os = "macos"))]
pub(super) const MOUNTS: usize = 128;

pub(super) const PATH_BYTES: usize = 4096;
const TOTAL_PATH_BYTES: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Error {
    Budget,
    Read,
    Limit,
}

pub(super) struct Sample {
    pub used: u64,
    pub total: u64,
    pub label: Tracked<String>,
}

struct Entry {
    start: usize,
    end: usize,
    total: u64,
    free: u64,
}

pub(super) struct Table {
    entries: Tracked<Vec<Entry>>,
    paths: Tracked<Vec<u8>>,
}

impl Table {
    fn new(pool: &Arc<Budget>) -> Result<Self, Error> {
        Ok(Self {
            entries: Tracked::new(
                Vec::new(),
                pool.lease(Kind::Monitor, 0).map_err(|_| Error::Budget)?,
            ),
            paths: Tracked::new(
                Vec::new(),
                pool.lease(Kind::Monitor, 0).map_err(|_| Error::Budget)?,
            ),
        })
    }

    pub(super) fn push(&mut self, path: &OsStr, total: u64, free: u64) -> Result<(), Error> {
        let bytes = path.as_encoded_bytes();
        if bytes.is_empty()
            || bytes.len() > PATH_BYTES
            || bytes.contains(&0)
            || self.entries.len() == MOUNTS
        {
            return Err(Error::Limit);
        }
        let end = self
            .paths
            .len()
            .checked_add(bytes.len())
            .filter(|n| *n <= TOTAL_PATH_BYTES)
            .ok_or(Error::Limit)?;
        if self.entries.len() == self.entries.data.capacity() {
            let capacity = (self.entries.data.capacity() * 2).clamp(4, MOUNTS);
            self.entries
                .reserve_capacity(capacity)
                .ok_or(Error::Budget)?;
        }
        if end > self.paths.data.capacity() {
            let capacity = (self.paths.data.capacity() * 2)
                .max(end)
                .clamp(256, TOTAL_PATH_BYTES);
            self.paths.reserve_capacity(capacity).ok_or(Error::Budget)?;
        }
        let start = self.paths.len();
        self.paths.data.extend_from_slice(bytes);
        self.entries.data.push(Entry {
            start,
            end,
            total,
            free: free.min(total),
        });
        Ok(())
    }

    fn path(&self, e: &Entry) -> &Path {
        Path::new(unsafe { OsStr::from_encoded_bytes_unchecked(&self.paths[e.start..e.end]) })
    }

    fn finish(self, pool: &Arc<Budget>) -> Result<Option<Sample>, Error> {
        let mut best: Option<&Entry> = None;
        for entry in self.entries.iter() {
            if entry.total == 0 {
                continue;
            }
            let path = self.path(entry);
            if self.entries.iter().any(|parent| {
                parent.total > 0 && self.path(parent) != path && path.starts_with(self.path(parent))
            }) {
                continue;
            }
            if best.is_none_or(|old| entry.total > old.total) {
                best = Some(entry);
            }
        }
        let Some(best) = best else {
            return Ok(None);
        };
        let path = self.path(best).as_os_str().as_encoded_bytes();
        let mut memory = pool
            .lease(Kind::Monitor, path.len() * 9 + 64)
            .map_err(|_| Error::Budget)?;
        let decoded = String::from_utf8_lossy(path);
        let mut text = String::with_capacity(path.len() * 3);
        for c in decoded.chars() {
            text.push(if c.is_control() { ' ' } else { c });
        }
        drop(decoded);
        memory.resize(text.capacity()).map_err(|_| Error::Budget)?;
        Ok(Some(Sample {
            used: best.total - best.free,
            total: best.total,
            label: Tracked::new(text, memory),
        }))
    }
}

pub(super) fn sample(pool: &Arc<Budget>) -> Result<Option<Sample>, Error> {
    let mut table = Table::new(pool)?;
    platform(&mut table, pool)?;
    table.finish(pool)
}

#[cfg(unix)]
pub(super) fn root_fallback() -> Option<(u64, u64, String)> {
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c"/".as_ptr(), &mut stat) } != 0 {
        return None;
    }
    let block = u64::from(stat.f_frsize as u32).max(stat.f_frsize as u64);
    let total = (stat.f_blocks as u64).checked_mul(block)?;
    let avail = (stat.f_bavail as u64).checked_mul(block)?.min(total);
    if total == 0 {
        return None;
    }
    Some((total - avail, total, "/".into()))
}

#[cfg(not(unix))]
pub(super) fn root_fallback() -> Option<(u64, u64, String)> {
    None
}

#[cfg(any(target_os = "linux", test))]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
use linux::collect as platform;
#[cfg(target_os = "macos")]
use macos::collect as platform;
#[cfg(windows)]
use windows::collect as platform;
#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn platform(_table: &mut Table, _pool: &Arc<Budget>) -> Result<(), Error> {
    Err(Error::Read)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outer_writable_volume_selection_is_component_based() {
        let pool = Budget::root(256 * 1024, 0).unwrap();
        let baseline = pool.snapshot().used;
        let mut t = Table::new(&pool).unwrap();
        for (p, total) in [("/data", 100), ("/data/cache", 900), ("/database", 200)] {
            t.push(OsStr::new(p), total, 10).unwrap();
        }
        let s = t.finish(&pool).unwrap().unwrap();
        assert_eq!(s.total, 200);
        assert!(s.label.data.contains("database"));
        drop(s);
        assert_eq!(pool.snapshot().used, baseline);
    }
}
