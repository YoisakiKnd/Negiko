//! Embedded rules use a deliberately small, linear-time line-regex dialect:
//! optional ^/$ anchors, escaped literals and at most one .* between literals.
//! Arrays are alternatives. The node has no dependency on a general regex engine.
use super::{RunState, observer::Observer};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(try_from = "String")]
struct LineRegex {
    start: bool,
    end: bool,
    left: String,
    right: Option<String>,
}

impl TryFrom<String> for LineRegex {
    type Error = &'static str;
    fn try_from(pattern: String) -> Result<Self, Self::Error> {
        fn literal(s: &str) -> Result<String, &'static str> {
            let mut out = String::new();
            let mut chars = s.chars();
            while let Some(c) = chars.next() {
                match c {
                    '\\' => out.push(chars.next().ok_or("dangling escape")?),
                    '.' | '*' | '+' | '?' | '$' | '^' | '|' | '[' | ']' | '(' | ')' | '{' | '}' => {
                        return Err("unsupported regex operator");
                    }
                    _ => out.push(c),
                }
            }
            Ok(out)
        }
        let start = pattern.starts_with('^');
        let end = pattern.ends_with('$') && !pattern.ends_with(r"\$");
        let body = &pattern[usize::from(start)..pattern.len() - usize::from(end)];
        let (left, right) = match body.split_once(".*") {
            Some((l, r)) => (literal(l)?, Some(literal(r)?)),
            None => (literal(body)?, None),
        };
        Ok(Self {
            start,
            end,
            left,
            right,
        })
    }
}

impl LineRegex {
    fn matches(&self, line: &str) -> bool {
        let Some(right) = &self.right else {
            return match (self.start, self.end) {
                (true, true) => line == self.left,
                (true, false) => line.starts_with(&self.left),
                (false, true) => line.ends_with(&self.left),
                _ => line.contains(&self.left),
            };
        };
        let rest = if self.start {
            line.strip_prefix(&self.left)
        } else {
            line.split_once(&self.left).map(|(_, r)| r)
        };
        rest.is_some_and(|r| {
            if self.end {
                r.ends_with(right)
            } else {
                r.contains(right)
            }
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuleFile {
    rules: Vec<Rules>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rules {
    min: [u32; 3],
    before: [u32; 3],
    lines: usize,
    waiting_approval: Vec<LineRegex>,
    allow: LineRegex,
    deny: LineRegex,
    footer: Option<LineRegex>,
    allow_keys: String,
    deny_keys: String,
    working: Vec<LineRegex>,
    idle: Vec<LineRegex>,
}

fn version_number(version: &str) -> Option<[u32; 3]> {
    version
        .split(|c: char| !c.is_ascii_digit() && c != '.')
        .find_map(|s| {
            let mut parts = s.split('.');
            Some([
                parts.next()?.parse().ok()?,
                parts.next()?.parse().ok()?,
                parts.next()?.parse().ok()?,
            ])
        })
}

impl Rules {
    pub fn load(agent: &str, version: Option<&str>) -> Result<Option<Self>, toml::de::Error> {
        let data = match agent {
            "claude-code" | "claude" => include_str!("../../agents/claude-code.toml"),
            "codex" => include_str!("../../agents/codex.toml"),
            "gemini" => include_str!("../../agents/gemini.toml"),
            _ => return Ok(None),
        };
        let file: RuleFile = toml::from_str(data)?;
        // SSH may not supply a version. Still require the full dialog signature.
        Ok(file.rules.into_iter().find(|r| {
            version
                .is_none_or(|v| version_number(v).is_some_and(|n| (r.min..r.before).contains(&n)))
        }))
    }

    pub(super) fn keys(&self, allow: bool) -> &[u8] {
        if allow {
            self.allow_keys.as_bytes()
        } else {
            self.deny_keys.as_bytes()
        }
    }

    pub fn recognize(&self, screen: &Observer) -> Option<(RunState, Option<String>)> {
        let rows = screen.last_lines(self.lines);
        let lines: Vec<_> = rows
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        let matches = |patterns: &[LineRegex], line: &str| patterns.iter().any(|r| r.matches(line));
        // The selected one-shot choice, refusal and footer must all be present,
        // in order at the bottom. A question in chat history is not a request.
        if let Some(q) = lines
            .iter()
            .rposition(|l| matches(&self.waiting_approval, l))
            && let Some(choice) = lines[q + 1..].iter().position(|l| self.allow.matches(l))
        {
            let end = q + 1 + choice;
            let mut tail = lines[end + 1..].iter();
            if tail.any(|l| self.deny.matches(l))
                && self
                    .footer
                    .as_ref()
                    .is_none_or(|footer| tail.next().is_some_and(|l| footer.matches(l)))
                && tail.next().is_none()
            {
                let excerpt = lines[q.saturating_sub(2)..end].join("\n");
                return Some((
                    RunState::WaitingApproval,
                    Some(excerpt.chars().take(512).collect()),
                ));
            }
        }
        let recent = &lines[lines.len().saturating_sub(6)..];
        if recent.iter().any(|l| matches(&self.working, l)) {
            Some((RunState::Working, None))
        } else if recent.iter().rev().take(4).any(|l| matches(&self.idle, l)) {
            Some((RunState::Idle, None))
        } else {
            None
        }
    }
}
