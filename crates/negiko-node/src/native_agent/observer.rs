//! Congminal owns rendering (including UTF-8, cursor moves and alternate buffers).
//! Its public ScreenState exposes titles but not bells/notifications. The bounded
//! side parser only taps those signals; it never responds to terminal queries.
use negiko_term::{ScreenError, ScreenState};
use std::{collections::VecDeque, time::Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Signal {
    Bell,
    Notification(String),
    Title(String),
}

pub struct Observer {
    screen: ScreenState,
    visible: String,
    changed: Instant,
    tap: Tap,
}

impl Observer {
    pub fn new(rows: u16, cols: u16) -> Result<Self, ScreenError> {
        Ok(Self {
            screen: ScreenState::new(rows, cols)?,
            visible: String::new(),
            changed: Instant::now(),
            tap: Tap::default(),
        })
    }

    pub(super) fn restore(&mut self, bytes: &[u8]) -> Result<(), ScreenError> {
        self.screen = negiko_term::ScreenSnapshot::decode(bytes)?.into_state();
        self.tap = Tap::default();
        self.refresh();
        Ok(())
    }

    pub fn feed(&mut self, bytes: &[u8]) {
        self.tap.feed(bytes);
        self.screen.process(bytes);
        if !self.screen.dirty_rows().is_empty() {
            self.refresh();
        }
    }

    pub fn resize(&mut self, rows: u16, cols: u16) -> Result<(), ScreenError> {
        self.screen.resize(rows, cols)?;
        self.refresh();
        Ok(())
    }

    fn refresh(&mut self) {
        // A cursor blink, title spinner, or repaint of identical text isn't activity.
        let text = self.screen.contents();
        if text != self.visible {
            self.visible = text;
            self.changed = Instant::now();
        }
        self.screen.clear_dirty();
    }

    pub fn last_lines(&self, n: usize) -> Vec<String> {
        let mut lines: Vec<_> = self
            .visible
            .lines()
            .rev()
            .take(n)
            .map(str::to_owned)
            .collect();
        lines.reverse();
        lines
    }

    pub fn title(&self) -> &str {
        self.screen.title()
    }
    pub fn cursor_position(&self) -> (u16, u16) {
        self.screen.cursor_position()
    }
    pub fn last_change_at(&self) -> Instant {
        self.changed
    }
    pub fn drain_signals(&mut self) -> Vec<Signal> {
        self.tap.queue.drain(..).collect()
    }
}

#[derive(Default, Clone, Copy)]
enum Mode {
    #[default]
    Text,
    Escape,
    Osc,
    Discard,
    String,
}

#[derive(Default)]
struct Tap {
    mode: Mode,
    payload: Vec<u8>,
    queue: VecDeque<Signal>,
}

impl Tap {
    fn push(&mut self, signal: Signal) {
        if self.queue.len() == 32 {
            self.queue.pop_front();
        }
        self.queue.push_back(signal);
    }

    fn feed(&mut self, bytes: &[u8]) {
        use Mode::*;
        for &byte in bytes {
            self.mode = match (self.mode, byte) {
                (_, 0x18 | 0x1a) => Text,
                (Osc, 7 | 0x1b) => {
                    self.finish();
                    if byte == 7 { Text } else { Escape }
                }
                (_, 0x1b) => Escape,
                (Escape, b']') => {
                    self.payload.clear();
                    Osc
                }
                (Escape, b'P' | b'X' | b'^' | b'_') => String,
                (String, _) => String,
                (Discard, 7) => Text,
                (Discard, _) => Discard,
                (Osc, _) if self.payload.len() >= 4096 => Discard,
                (Osc, _) => {
                    self.payload.push(byte);
                    Osc
                }
                (_, 7) => {
                    self.push(Signal::Bell);
                    Text
                }
                _ => Text,
            };
        }
    }

    fn finish(&mut self) {
        let Ok(frame) = std::str::from_utf8(&self.payload) else {
            return;
        };
        let Some((code, data)) = frame.split_once(';') else {
            return;
        };
        let message = match code {
            "0" | "2" => return self.push(Signal::Title(data.to_owned())),
            // OSC 9;4;... is a progress report, not a notification.
            "9" if !data.starts_with("4;") => data,
            "777" => {
                let Some(body) = data.strip_prefix("notify;") else {
                    return;
                };
                body.split_once(';').map_or(body, |(_, message)| message)
            }
            "99" => {
                let Some((meta, body)) = data.split_once(';') else {
                    return;
                };
                // Do not infer state from partial, encoded or non-text kitty messages.
                if meta.split(':').any(|m| {
                    matches!(m, "e=1" | "d=0")
                        || (m.starts_with("p=") && !matches!(m, "p=title" | "p=body"))
                }) {
                    return;
                }
                body
            }
            _ => return,
        };
        self.push(Signal::Notification(message.to_owned()));
    }
}
