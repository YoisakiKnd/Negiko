//! Streaming side channel. The grid is independent; this only parses controls
//! and printable text, and never needs to inspect or copy screen cells.
use crate::Bus;
use anyhow::{Result, ensure};
use negiko_protocol::{ControlOp as Op, PtySessionInfo, ShellIntegrationState};
use negiko_term::vt::{Params, Perform};

pub(super) struct Scanner {
    pub info: PtySessionInfo,
    dirty: bool,
    bracketed: bool,
}
impl Scanner {
    pub fn new(info: PtySessionInfo) -> Self {
        Self {
            info,
            dirty: false,
            bracketed: false,
        }
    }
    pub fn publish(&mut self, bus: &Bus, id: &str) {
        if std::mem::take(&mut self.dirty) {
            bus.emit(
                id,
                Op::PtySessionUpdated {
                    session: self.info.clone(),
                },
            );
        }
    }
    pub fn exit(&mut self, code: Option<i32>) {
        self.info.exited = true;
        self.info.exit_code = code;
        self.dirty = true;
    }
    pub fn set_meta(&mut self, title: Option<String>, pinned: Option<bool>) {
        if let Some(title) = title
            && title != self.info.title
        {
            self.info.title = title;
            self.dirty = true;
        }
        if let Some(pinned) = pinned
            && pinned != self.info.pinned
        {
            self.info.pinned = pinned;
            self.dirty = true;
        }
    }
    pub fn paste(&self, text: &str) -> Result<Vec<u8>> {
        ensure!(text.len() <= 16 * 1024, "paste exceeds 16 KiB");
        ensure!(
            !text.contains(['\x1b', '\r']) && !text.ends_with('\n'),
            "invalid paste"
        );
        Ok(if self.bracketed {
            format!("\x1b[200~{text}\x1b[201~").into_bytes()
        } else {
            text.as_bytes().to_vec()
        })
    }
}
impl Perform for Scanner {
    fn print(&mut self, _: char) {}
    fn print_ascii(&mut self, _: &[u8]) {}
    fn execute(&mut self, _: u8) {}
    fn csi_dispatch(&mut self, params: &Params, intermediates: &[u8], ignore: bool, action: u8) {
        if !ignore
            && intermediates == b"?"
            && matches!(action, b'h' | b'l')
            && params.iter().any(|p| p == [2004])
        {
            self.bracketed = action == b'h';
        }
    }
    fn esc_dispatch(&mut self, intermediates: &[u8], ignore: bool, byte: u8) {
        if !ignore && intermediates.is_empty() && byte == b'c' {
            self.bracketed = false;
        }
    }
    fn osc_dispatch(&mut self, params: &[&[u8]], _: bool) {
        match params {
            [b"0" | b"2", parts @ ..] => self.set_meta(
                Some(String::from_utf8_lossy(&parts.join(&b';')).into_owned()),
                None,
            ),
            [b"7", parts @ ..] => {
                if let Some(path) = negiko_term::osc7_path(parts)
                    && path != self.info.cwd
                {
                    self.info.cwd = path;
                    self.dirty = true;
                }
            }
            [b"133", b"A" | b"B" | b"C" | b"D" | b"E", ..] => {
                if self.info.shell_integration != ShellIntegrationState::Osc133 {
                    self.info.shell_integration = ShellIntegrationState::Osc133;
                    self.dirty = true;
                }
            }
            _ => {}
        }
    }
}
