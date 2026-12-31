use crate::{ComputerReport, collapse::Snapshot};
use std::collections::HashMap;
fn delta(old: &Snapshot, now: &Snapshot) -> Option<String> {
    if (
        old.pid,
        old.window,
        old.bounds,
        old.menu,
        old.truncated,
        old.score < 0.18,
    ) != (
        now.pid,
        now.window,
        now.bounds,
        now.menu,
        now.truncated,
        now.score < 0.18,
    ) {
        return None;
    }
    let mut prior: HashMap<_, _> = old.controls.iter().map(|c| (&c.id, c)).collect();
    let mut lines = vec!["[Computer Delta]".to_owned()];
    for n in &now.controls {
        match prior.remove(&n.id) {
            None => lines.push(format!("+ {}", n.line)),
            Some(p) if p.line != n.line || p.bounds != n.bounds => {
                lines.push(format!("~ {}", n.line))
            }
            _ => (),
        }
    }
    for n in &old.controls {
        if prior.contains_key(&n.id) {
            lines.push(format!("- {}", n.id))
        }
    }
    if (lines.len() - 1) * 100 >= 45 * now.controls.len().max(old.controls.len()).max(1) {
        return None;
    }
    if now.title != old.title {
        lines.push(format!("~ title {:?}", now.title))
    }
    Some(lines.join("\n"))
}
pub(crate) fn render(old: Option<&Snapshot>, now: &Snapshot) -> ComputerReport {
    let patch = old.and_then(|s| delta(s, now));
    let delta = patch.is_some();
    let text = patch.unwrap_or_else(|| now.full());
    ComputerReport {
        raw_ax_tokens: now.raw,
        emitted_tokens: negiko_toksave::estimate_tokens(&text),
        delta,
        text,
        ax_coverage_score: now.score,
        ..Default::default()
    }
}
