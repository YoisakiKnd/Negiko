//! Native PTY observation and session lifecycle. Only the runtime writes keys.
pub mod catalog;
pub mod notify;
pub mod observer;
pub mod recognizers;
mod runtime;
pub(crate) use runtime::Registry;

use notify::{HookState, Notice};
use observer::{Observer, Signal};
use recognizers::Rules;
use std::time::{Duration, Instant};

pub use negiko_protocol::{AgentRunState as RunState, AgentStateSource as Source};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Transition {
    pub state: RunState,
    pub source: Source,
    pub prompt_excerpt: Option<String>,
}

impl Transition {
    fn new(state: RunState, source: Source, excerpt: Option<String>) -> Self {
        Self {
            state,
            source,
            prompt_excerpt: excerpt
                .filter(|_| state == RunState::WaitingApproval)
                .map(|s| s.chars().take(512).collect()),
        }
    }

    fn hook(notice: Notice) -> Self {
        let state = match notice.state {
            HookState::WaitingApproval => RunState::WaitingApproval,
            HookState::Working => RunState::Working,
            HookState::Idle => RunState::Idle,
            HookState::Done => RunState::Done,
        };
        Self::new(state, Source::Hook, notice.message)
    }

    fn osc(signal: Signal) -> Option<Self> {
        // Titles can be directory names. BEL and "Action Required" alone
        // are not permission evidence. Codex also sends plain replies via
        // OSC 9; don't interpret arbitrary questions as permission prompts.
        let Signal::Notification(text) = signal else {
            return None;
        };
        let status = text.trim();
        let state = match status {
            s if s
                .strip_prefix("Approval requested: ")
                .is_some_and(|cmd| !cmd.trim().is_empty()) =>
            {
                RunState::WaitingApproval
            }
            "waiting_approval" | "Approval required" | "Permission required" => {
                RunState::WaitingApproval
            }
            "working" | "Working" => RunState::Working,
            "idle" | "Agent turn complete" | "Claude is waiting for your input" => RunState::Idle,
            "done" => RunState::Done,
            _ => return None,
        };
        Some(Self::new(state, Source::Osc, Some(text)))
    }
}

pub struct Tracker {
    rules: Option<Rules>,
    current: Transition,
    last_match: Instant,
    sampled: Option<Instant>,
    screen_match: Option<Transition>,
    answered: bool,
}

impl Tracker {
    pub fn new(rules: Option<Rules>) -> Self {
        Self {
            rules,
            current: Transition::new(RunState::Starting, Source::Screen, None),
            last_match: Instant::now(),
            sampled: None,
            screen_match: None,
            answered: false,
        }
    }

    pub fn current(&self) -> &Transition {
        &self.current
    }

    // Inactivity alone can mean SSH authentication or an unrecognized trust
    // dialog. Never press Enter there, or over a still-visible choice menu.
    fn ready_for_prompt(&self) -> bool {
        self.current.state == RunState::Idle
            && match &self.screen_match {
                Some(screen) => screen.state == RunState::Idle,
                None => self.current.source != Source::Screen,
            }
    }

    /// Sample after output or hook activity and on a timer. Don't replay an
    /// unchanged lower-priority screen as a fresh transition on timer ticks.
    pub fn update(
        &mut self,
        now: Instant,
        screen: &mut Observer,
        hook: Option<Notice>,
    ) -> Option<Transition> {
        let osc = screen
            .drain_signals()
            .into_iter()
            .rev()
            .find_map(Transition::osc);
        let mut new_match = false;
        if self.sampled != Some(screen.last_change_at()) {
            self.sampled = Some(screen.last_change_at());
            let next = self
                .rules
                .as_ref()
                .and_then(|r| r.recognize(screen))
                .map(|(state, excerpt)| Transition::new(state, Source::Screen, excerpt));
            // Elapsed seconds or spinner animation in an old frame must not
            // undo a hook that arrived before its corresponding redraw.
            new_match = next != self.screen_match;
            if new_match {
                self.answered = false;
            }
            self.screen_match = next;
        }
        let mut evidence = hook.map(Transition::hook).or(osc);
        if evidence.is_none() && new_match {
            evidence = self.screen_match.clone();
        }
        if let Some(mut next) = evidence {
            if self.answered && next.state == RunState::WaitingApproval {
                // A delayed notification is not a new dialog.
                return None;
            }
            self.last_match = now;
            // Enrich a hook without downgrading its source when the dialog
            // arrives in the next PTY read.
            if next.state == self.current.state
                && (next.source == Source::Screen || self.current.source == Source::Hook)
            {
                next.source = self.current.source;
            }
            if next.state == RunState::WaitingApproval
                && let Some(dialog) = &self.screen_match
                && dialog.state == next.state
            {
                next.prompt_excerpt.clone_from(&dialog.prompt_excerpt);
            }
            return self.transition(next);
        }
        if self
            .screen_match
            .as_ref()
            .is_some_and(|s| s.state == self.current.state)
        {
            self.last_match = now;
            return None;
        }
        let state = if now.saturating_duration_since(self.last_match) >= Duration::from_secs(30) {
            RunState::Unknown
        } else if self.current.state != RunState::WaitingApproval
            && now.saturating_duration_since(self.last_match.max(screen.last_change_at()))
                >= Duration::from_secs(4)
        {
            RunState::Idle
        } else {
            return None;
        };
        if self.current.state == state {
            return None;
        }
        self.transition(Transition::new(state, Source::Screen, None))
    }

    fn decided(&mut self) -> Transition {
        // Retain the old screen match until the TUI actually redraws. A
        // second RPC against the same visible dialog must not write twice.
        self.last_match = Instant::now();
        self.answered = true;
        self.current = Transition::new(RunState::Working, Source::Screen, None);
        self.current.clone()
    }

    pub fn exited(&mut self, success: bool) -> Option<Transition> {
        self.transition(Transition::new(
            if success {
                RunState::Done
            } else {
                RunState::Error
            },
            Source::Screen,
            None,
        ))
    }

    fn transition(&mut self, next: Transition) -> Option<Transition> {
        if matches!(self.current.state, RunState::Done | RunState::Error) || self.current == next {
            return None;
        }
        self.current = next.clone();
        Some(next)
    }

    /// Only for a separately authorized, explicit decision. Refuse stale
    /// prompts or hook-only requests with no confirmed key bindings on screen.
    pub fn decision_keys(&self, screen: &Observer, allow: bool) -> Option<&[u8]> {
        if self.current.state != RunState::WaitingApproval
            || self.sampled != Some(screen.last_change_at())
            || self.screen_match.as_ref()?.state != RunState::WaitingApproval
        {
            return None;
        }
        Some(self.rules.as_ref()?.keys(allow))
    }
}
