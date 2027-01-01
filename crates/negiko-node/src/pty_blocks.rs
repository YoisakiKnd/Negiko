//! Streaming side channel. The grid is independent; this only parses controls
//! and printable text, and never needs to inspect or copy screen cells.
use crate::Bus;
use anyhow::{Context, Result, ensure};
use negiko_protocol::{
    BlockSource, CommandBlock, ControlOp as Op, PtySessionInfo, PtySessionKind,
    ShellIntegrationState,
};
use negiko_term::vt::{Params, Perform};
use std::collections::VecDeque;
use uuid::Uuid;

const BLOCK_LIMIT: usize = 200;
const OUTPUT_LIMIT: usize = 256 * 1024;
const COMMAND_LIMIT: usize = 16 * 1024;

fn now() -> u64 {
    chrono::Utc::now().timestamp_millis() as u64
}

/// Input is always complete UTF-8 from the VT parser. Clip the oldest bytes
/// before appending, so a full ring doesn't double its capacity on every wrap.
#[derive(Default)]
pub(super) struct Tail {
    bytes: VecDeque<u8>,
    total: u64,
}
impl Tail {
    pub fn append(&mut self, data: &[u8], limit: usize) {
        self.total += data.len() as u64;
        let data = &data[data.len().saturating_sub(limit)..];
        self.bytes
            .drain(..(self.bytes.len() + data.len()).saturating_sub(limit));
        self.bytes.extend(data);
    }
    pub fn read(&self, limit: usize) -> (String, bool) {
        let mut start = self.bytes.len().saturating_sub(limit);
        while self.bytes.get(start).is_some_and(|b| b & 0xc0 == 0x80) {
            start += 1;
        }
        let data: Vec<_> = self.bytes.range(start..).copied().collect();
        (
            String::from_utf8(data).expect("VT parser emits UTF-8"),
            self.total > (self.bytes.len() - start) as u64,
        )
    }
}

struct Block {
    meta: CommandBlock,
    output: Tail,
}

#[derive(Default)]
pub(super) struct History(VecDeque<Block>);
impl History {
    pub fn query(&self, id: Uuid, max: Option<u64>) -> Result<Op> {
        let b = self
            .0
            .iter()
            .find(|b| b.meta.block_id == id)
            .context("unknown command block")?;
        let (output, truncated) = b
            .output
            .read(max.unwrap_or(u64::MAX).min(OUTPUT_LIMIT as u64) as usize);
        Ok(Op::PtyBlockOutput {
            block: b.meta.clone(),
            output,
            truncated,
        })
    }
    pub fn len(&self) -> usize {
        self.0.len()
    }
}

pub(super) struct Scanner {
    pub info: PtySessionInfo,
    // ACP must see even a short command's very first bytes, before a client
    // could subscribe to the lossy broadcast tap. Flush once per PTY chunk.
    pub plain: Option<Vec<u8>>,
    dirty: bool,
    bracketed: bool,
    alt: bool,
    seq: u64,
    echo: Option<String>,
    explicit: Option<String>,
    pub history: History,
    changed_from: Option<u64>,
}
impl Scanner {
    pub fn new(info: PtySessionInfo) -> Self {
        Self {
            info,
            plain: None,
            dirty: false,
            bracketed: false,
            alt: false,
            seq: 0,
            echo: None,
            explicit: None,
            history: History::default(),
            changed_from: None,
        }
    }
    pub fn publish(&mut self, bus: &Bus, id: &str) {
        if let Some(first) = self.changed_from.take() {
            let blocks = self
                .history
                .0
                .iter()
                .filter(|b| b.meta.seq >= first)
                .map(|b| b.meta.clone())
                .collect();
            bus.emit(
                id,
                Op::PtyBlocks {
                    session_id: self.info.session_id,
                    blocks,
                },
            );
        }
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
        self.finish(code);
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
    fn active(&mut self) -> Option<&mut Block> {
        self.history
            .0
            .back_mut()
            .filter(|b| b.meta.finished_at_ms.is_none())
    }
    fn finish(&mut self, code: Option<i32>) {
        if let Some(b) = self.active() {
            b.meta.finished_at_ms = Some(now());
            b.meta.exit_code = code;
            let seq = b.meta.seq;
            self.changed_from.get_or_insert(seq);
        }
        self.echo = None;
        self.explicit = None;
    }
    fn text(&mut self, text: &str) {
        if let Some(plain) = &mut self.plain {
            plain.extend_from_slice(text.as_bytes());
        }
        if let Some(b) = self.active() {
            b.output.append(text.as_bytes(), OUTPUT_LIMIT);
            b.meta.output_bytes = b.output.total;
        } else if let Some(echo) = &mut self.echo
            && echo.len() < COMMAND_LIMIT
        {
            echo.push_str(
                &text[..text.floor_char_boundary((COMMAND_LIMIT - echo.len()).min(text.len()))],
            );
        }
    }
    fn mark(&mut self, mark: &[u8], parts: &[&[u8]]) {
        // Prefer explicit command text on C, then E. With classic A/B/C/D
        // shells, B..C echo is best effort (no cursor-edit/redraw emulation).
        let command = || {
            String::from_utf8_lossy(&parts.join(&b';'))
                .trim()
                .to_owned()
        };
        match mark {
            b"A" => self.finish(None),
            b"B" => self.echo = Some(String::new()),
            b"E" => {
                let cmd = command();
                if let Some(b) = self.active() {
                    b.meta.command = cmd;
                    let seq = b.meta.seq;
                    self.changed_from.get_or_insert(seq);
                } else {
                    self.explicit = Some(cmd);
                }
            }
            b"C" => {
                let mut cmd = command();
                if cmd.is_empty() {
                    cmd = match self.explicit.take() {
                        Some(explicit) => explicit.trim().to_owned(),
                        None => collapse_redraw(self.echo.take().unwrap_or_default().trim()),
                    };
                }
                self.finish(None);
                let meta = CommandBlock {
                    block_id: Uuid::new_v4(),
                    session_id: self.info.session_id,
                    seq: self.seq,
                    command: cmd,
                    cwd: Some(self.info.cwd.clone()),
                    started_at_ms: now(),
                    finished_at_ms: None,
                    exit_code: None,
                    source: if self.info.kind == PtySessionKind::Shell {
                        BlockSource::Shell
                    } else {
                        BlockSource::AgentPty
                    },
                    agent_session_id: self.info.owner_agent_session_id,
                    output_bytes: 0,
                };
                if self.history.len() == BLOCK_LIMIT {
                    self.history.0.pop_front();
                }
                self.history.0.push_back(Block {
                    meta,
                    output: Tail::default(),
                });
                self.changed_from.get_or_insert(self.seq);
                self.seq += 1;
            }
            b"D" => self.finish(
                parts
                    .first()
                    .and_then(|v| std::str::from_utf8(v).ok()?.parse().ok()),
            ),
            _ => {}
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
    fn print(&mut self, c: char) {
        self.text(c.encode_utf8(&mut [0; 4]));
    }
    fn print_ascii(&mut self, bytes: &[u8]) {
        self.text(std::str::from_utf8(bytes).expect("ASCII"));
    }
    fn execute(&mut self, byte: u8) {
        match byte {
            b'\n' => self.text("\n"),
            b'\t' => self.text("\t"),
            8 => {
                if let Some(echo) = &mut self.echo {
                    echo.pop();
                }
            }
            _ => {}
        }
    }
    fn csi_dispatch(&mut self, params: &Params, intermediates: &[u8], ignore: bool, action: u8) {
        if !ignore && intermediates == b"?" && matches!(action, b'h' | b'l') {
            for p in params.iter() {
                match p {
                    [2004] => self.bracketed = action == b'h',
                    [47 | 1047 | 1049] => self.alt = action == b'h',
                    _ => {}
                }
            }
        }
    }
    fn esc_dispatch(&mut self, intermediates: &[u8], ignore: bool, byte: u8) {
        if !ignore && intermediates.is_empty() && byte == b'c' {
            self.bracketed = false;
            self.alt = false;
        }
    }
    fn osc_dispatch(&mut self, params: &[&[u8]], _: bool) {
        match params {
            [b"0" | b"2", parts @ ..] => self.set_meta(
                Some(String::from_utf8_lossy(&parts.join(&b';')).into_owned()),
                None,
            ),
            [b"7", parts @ ..] if !self.alt => {
                if let Some(path) = negiko_term::osc7_path(parts)
                    && path != self.info.cwd
                {
                    self.info.cwd = path;
                    self.dirty = true;
                }
            }
            [
                b"133",
                mark @ (b"A" | b"B" | b"C" | b"D" | b"E"),
                parts @ ..,
            ] if !self.alt => {
                self.mark(mark, parts);
                if self.info.shell_integration != ShellIntegrationState::Osc133 {
                    self.info.shell_integration = ShellIntegrationState::Osc133;
                    self.dirty = true;
                }
            }
            _ => {}
        }
    }
}

/// Line editors (zsh ZLE with syntax highlighting or autosuggestions, fish)
/// redraw the whole input line on Enter. Without cursor emulation the B..C
/// echo then holds the command twice, e.g. `lsls`. Collapse an exact repeat.
fn collapse_redraw(echo: &str) -> String {
    let len = echo.len();
    if len >= 2 && len.is_multiple_of(2) && echo.is_char_boundary(len / 2) {
        let (a, b) = echo.split_at(len / 2);
        if a == b {
            return a.to_owned();
        }
    }
    echo.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn scanner() -> Scanner {
        Scanner::new(
            serde_json::from_value(serde_json::json!({
                "session_id":Uuid::new_v4(),"title":"test","cwd":"/tmp","created_at_ms":0
            }))
            .unwrap(),
        )
    }
    #[test]
    fn explicit_command_wins_over_redrawn_echo() {
        let mut scanner = scanner();
        let mut parser = negiko_term::vt::Parser::new();
        parser.advance(
            &mut scanner,
            b"\x1b]133;A\x07$ \x1b]133;B\x07fastfetch\rfastfetch\x1b]133;E;fastfetch\x07\x1b]133;C\x07out",
        );
        assert_eq!(scanner.history.0[0].meta.command, "fastfetch");
    }
    #[test]
    fn redrawn_echo_without_explicit_command_is_collapsed() {
        let mut scanner = scanner();
        let mut parser = negiko_term::vt::Parser::new();
        parser.advance(
            &mut scanner,
            b"\x1b]133;A\x07$ \x1b]133;B\x07fastfetch\rfastfetch\x1b]133;C\x07out",
        );
        assert_eq!(scanner.history.0[0].meta.command, "fastfetch");
        assert_eq!(collapse_redraw("echo hi"), "echo hi");
        assert_eq!(collapse_redraw("界界"), "界");
    }
    #[test]
    fn split_controls_and_utf8_are_bounded_per_block_and_session() {
        let mut scanner = Scanner::new(
            serde_json::from_value(serde_json::json!({
                "session_id":Uuid::new_v4(),"title":"test","cwd":"/tmp","created_at_ms":0
            }))
            .unwrap(),
        );
        let mut parser = negiko_term::vt::Parser::new();
        for byte in "\x1b]133;C;echo 界\x1b\\\x1b[35m界\x1b[m".as_bytes() {
            parser.advance(&mut scanner, &[*byte]);
        }
        let block_id = scanner.history.0[0].meta.block_id;
        parser.advance(&mut scanner, &vec![b'x'; OUTPUT_LIMIT - 1]);
        parser.advance(&mut scanner, b"\x1b]133;D;42\x07");
        let Op::PtyBlockOutput {
            block,
            output,
            truncated,
        } = scanner.history.query(block_id, None).unwrap()
        else {
            panic!()
        };
        assert_eq!(block.command, "echo 界");
        assert_eq!(block.output_bytes, OUTPUT_LIMIT as u64 + 2);
        assert_eq!(block.exit_code, Some(42));
        assert!(truncated);
        assert_eq!(output, "x".repeat(OUTPUT_LIMIT - 1));
        for _ in 0..BLOCK_LIMIT {
            parser.advance(&mut scanner, b"\x1b]133;C\x07\x1b]133;D;0\x07");
        }
        assert_eq!(scanner.history.len(), BLOCK_LIMIT);
        assert!(scanner.history.query(block_id, None).is_err());
        assert_eq!(
            scanner.history.0.back().unwrap().meta.seq,
            BLOCK_LIMIT as u64
        );
    }
}
