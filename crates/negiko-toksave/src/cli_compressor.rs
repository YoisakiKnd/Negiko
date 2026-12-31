use crate::{
    estimate_tokens,
    scrubber::{collapse, diagnostic, terminal_text},
};
use std::{collections::BTreeMap, fmt::Write};

#[derive(Debug, Clone)]
pub struct CompressedOutput {
    pub text: String,
    pub raw_tokens: u64,
    pub compressed_tokens: u64,
}
impl CompressedOutput {
    pub fn saved_tokens(&self) -> u64 {
        self.raw_tokens.saturating_sub(self.compressed_tokens)
    }
}

/// A soft budget: never discard diagnostics or changed source to meet it.
pub fn compress_command_output(
    command_hint: Option<&str>,
    raw_output: &str,
    budget_tokens: u64,
) -> CompressedOutput {
    let raw_tokens = estimate_tokens(raw_output);
    let clean = terminal_text(raw_output);
    let cmd = command_hint.unwrap_or_default();
    let program = cmd
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .rsplit('/')
        .next()
        .unwrap_or_default();
    let text = if clean.lines().any(|l| l.starts_with("diff --git ")) || cmd.contains("git diff") {
        diff(&clean, budget_tokens)
    } else if cmd.contains("git status") || cmd.contains("git log") || cmd.contains("git show") {
        // Commit messages and paths can themselves look like test output.
        window(&clean, budget_tokens)
    } else if matches!(program, "rg" | "grep" | "find" | "ls") {
        search(&clean, budget_tokens)
    } else if [
        "cargo test",
        "cargo check",
        "cargo clippy",
        "cargo build",
        "rustc",
        "vitest",
        "jest",
        "pytest",
        "go test",
        "nsh test",
    ]
    .iter()
    .any(|s| cmd.contains(s))
        || clean
            .lines()
            .any(|l| noise(l).is_some() || l.starts_with("test result:"))
    {
        runner(&clean)
    } else if !clean
        .lines()
        .any(|l| l.contains("--> ") || l.starts_with("error") || l.starts_with("warning:"))
        && clean
            .lines()
            .filter(|l| parse_match(l).is_some())
            .take(3)
            .count()
            == 3
    {
        search(&clean, budget_tokens)
    } else {
        window(&collapse(&clean), budget_tokens)
    };
    CompressedOutput {
        raw_tokens,
        compressed_tokens: estimate_tokens(&text),
        text,
    }
}

// true = pass, false = build. Use positive recognition, never a whitelist
// of known errors: continuation lines and assertion diffs must survive too.
fn noise(line: &str) -> Option<bool> {
    let l = line.trim();
    if l.starts_with("Compiling ") || l.starts_with("Checking ") {
        return Some(false);
    }
    if (l.starts_with("test ") && l.ends_with(" ... ok"))
        || l.starts_with("✓ ")
        || l.starts_with("✔ ")
        || l.starts_with("PASS ")
        || l.starts_with("--- PASS: ")
        || l.starts_with("ok  ")
        || l.starts_with("ok\t")
        || (l.contains("::") && (l.ends_with(" PASSED") || l.contains(" PASSED [")))
    {
        return Some(true);
    }
    None
}
fn runner(raw: &str) -> String {
    let (mut passed, mut built) = (0, 0);
    let mut keep = String::new();
    let mut failure = false;
    for line in raw.split_inclusive('\n') {
        if line.starts_with("failures:")
            || line.contains("panicked at")
            || line.contains("assertion failed")
            || line.contains("=== FAILURES ===")
        {
            failure = true
        }
        if !failure
            && let Some(pass) = noise(line)
            && !diagnostic(line)
        {
            if pass { passed += 1 } else { built += 1 }
        } else {
            keep.push_str(line)
        }
    }
    if passed + built == 0 {
        return keep;
    }
    let summary = format!("[toksave: collapsed {passed} passing tests & {built} compile steps]\n");
    if summary.len() + keep.len() >= raw.len() {
        raw.into()
    } else {
        summary + &keep
    }
}

fn generated(path: &str) -> bool {
    matches!(
        path.rsplit('/').next(),
        Some("Cargo.lock" | "package-lock.json" | "pnpm-lock.yaml" | "yarn.lock")
    ) || path.ends_with(".map")
        || path.ends_with(".min.js")
}
fn diff(raw: &str, budget: u64) -> String {
    let mut out = String::new();
    let mut lines = raw.split_inclusive('\n').peekable();
    while let Some(line) = lines.next() {
        if let Some((_, path)) = line
            .strip_prefix("diff --git ")
            .and_then(|s| s.trim_end().rsplit_once(" b/"))
            && generated(path)
        {
            let (mut plus, mut minus) = (0, 0);
            let mut hunk = false;
            while let Some(l) =
                lines.next_if(|l| !l.starts_with("diff --git ") && !l.starts_with("commit "))
            {
                hunk |= l.starts_with("@@");
                plus += usize::from(hunk && l.starts_with('+'));
                minus += usize::from(hunk && l.starts_with('-'));
            }
            let _ = writeln!(
                out,
                "[toksave: omitted {path} diff (+{plus}/-{minus} lines)]"
            );
        } else {
            out.push_str(line)
        }
    }
    if estimate_tokens(&out) <= budget {
        return out;
    }
    let mut hunk = false;
    out.split_inclusive('\n')
        .filter(|l| {
            if l.starts_with("diff --git ") || l.starts_with("commit ") {
                hunk = false
            }
            hunk |= l.starts_with("@@");
            !hunk || !l.starts_with(' ')
        })
        .collect()
}

fn parse_match(line: &str) -> Option<(&str, &str, &str)> {
    let mut parts = line.splitn(3, ':');
    let path = parts.next()?;
    let n = parts.next()?;
    if path.is_empty() || path.trim() != path || n.parse::<u64>().is_err() {
        return None;
    }
    Some((path, n, parts.next()?))
}
fn search(raw: &str, budget: u64) -> String {
    let mut groups = BTreeMap::<&str, Vec<String>>::new();
    let mut out = String::new();
    let directory = estimate_tokens(raw) > budget && !raw.lines().any(|l| l.contains(':'));
    for line in raw.lines() {
        if directory
            && let Some((dir, name)) = line.rsplit_once('/')
            && !dir.is_empty()
        {
            groups
                .entry(&line[..=dir.len()])
                .or_default()
                .push(name.into());
        } else if let Some((path, n, m)) = parse_match(line) {
            groups.entry(path).or_default().push(format!("L{n}: {m}"));
        } else if let Some((path, m)) = line.split_once(':')
            && !path.contains(' ')
            && !diagnostic(line)
        {
            groups.entry(path).or_default().push(m.into());
        } else {
            let _ = writeln!(out, "{line}");
        }
    }
    if groups.is_empty() {
        return window(raw, budget);
    }
    let cap = (budget / groups.len() as u64 / 24).clamp(1, 16) as usize;
    for (path, items) in groups {
        let shown = items.len().min(cap);
        let kind = if directory { "entries" } else { "matches" };
        let _ = write!(
            out,
            "{path} ({} {kind}): {}",
            items.len(),
            items[..shown].join(", ")
        );
        if shown < items.len() {
            if directory {
                let _ = write!(out, " [toksave: omitted {} entries]", items.len() - shown);
            } else {
                let _ = write!(out, " [+{} more matches in this file]", items.len() - shown);
            }
        }
        out.push('\n');
    }
    if directory { window(&out, budget) } else { out }
}

pub fn window(raw: &str, budget: u64) -> String {
    if estimate_tokens(raw) <= budget {
        return raw.into();
    }
    let lines: Vec<_> = raw.split_inclusive('\n').collect();
    if lines.len() == 1 && !diagnostic(raw) {
        // A minified JSON response is often one line. Preserve both ends
        // instead of returning only an omission marker.
        let half = (budget.saturating_sub(16) as usize)
            .min(raw.len() / 3)
            .max(1);
        let head = raw.ceil_char_boundary(half);
        let tail = raw.floor_char_boundary(raw.len().saturating_sub(half));
        if head >= tail {
            return raw.into();
        }
        let omitted = estimate_tokens(&raw[head..tail]);
        return format!(
            "{}[toksave: omitted {omitted} tokens within line]{}",
            &raw[..head],
            &raw[tail..]
        );
    }
    let mut keep = vec![false; lines.len()];
    // Reserve both ends even if diagnostics alone would exhaust the budget.
    if lines.len() > 1 {
        keep[0] = true;
        keep[lines.len() - 1] = true;
    }
    for (i, l) in lines.iter().enumerate() {
        if diagnostic(l) {
            keep[i.saturating_sub(1)..(i + 2).min(lines.len())].fill(true)
        }
    }
    let mut left = budget.saturating_sub(16);
    for (line, &show) in lines.iter().zip(&keep) {
        if show {
            left = left.saturating_sub(estimate_tokens(line))
        }
    }
    for i in 0..lines.len() {
        let j = if i % 2 == 0 {
            i / 2
        } else {
            lines.len() - 1 - i / 2
        };
        if !keep[j] {
            let n = estimate_tokens(lines[j]);
            if n <= left {
                left -= n;
                keep[j] = true
            }
        }
    }
    let mut out = String::new();
    let mut i = 0;
    while i < lines.len() {
        if keep[i] {
            out.push_str(lines[i]);
            i += 1;
            continue;
        }
        let start = i;
        while i < lines.len() && !keep[i] {
            i += 1
        }
        let tokens = estimate_tokens(&lines[start..i].concat());
        let _ = writeln!(
            out,
            "[toksave: omitted {} lines, {tokens} tokens]",
            i - start
        );
    }
    out
}
