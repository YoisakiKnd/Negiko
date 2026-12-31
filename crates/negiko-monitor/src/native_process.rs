//! Fixed-record, selected-PID adapters.
use crate::{ProcessEntry, sanitize_process_name};

pub(super) struct Record {
    pub start: u64,
    pub milliseconds: u64,
    pub row: ProcessEntry,
}

#[cfg(any(target_os = "linux", test))]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
pub(super) use linux::{Clock, read};
#[cfg(target_os = "macos")]
pub(super) use macos::{Clock, read};
#[cfg(windows)]
pub(super) use windows::{Clock, read};

pub(crate) fn label(pid: u32, raw: &str) -> String {
    sanitize_process_name(pid, raw)
}
