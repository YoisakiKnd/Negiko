use crate::{BrowserOutput, snapshot::Snapshot};
use negiko_toksave::estimate_tokens;
use std::collections::HashMap;
fn patch(old: &Snapshot, new: &Snapshot) -> Option<String> {
    if old.page.document != new.page.document
        || reqwest::Url::parse(&old.page.url).ok()?.origin()
            != reqwest::Url::parse(&new.page.url).ok()?.origin()
    {
        return None;
    }
    let mut prior: HashMap<_, _> = old.nodes.iter().map(|n| (&n.id, &n.line)).collect();
    let mut changes = Vec::new();
    for node in &new.nodes {
        match prior.remove(&node.id) {
            None => changes.push(format!("+ {}", node.line)),
            Some(s) if *s != node.line => changes.push(format!("~ {}", node.line)),
            _ => (),
        }
    }
    for node in &old.nodes {
        if prior.contains_key(&node.id) {
            changes.push(format!("- {}", node.id))
        }
    }
    if changes.len() * 100 >= 45 * new.nodes.len().max(old.nodes.len()).max(1) {
        return None;
    }
    if new.summary != old.summary {
        changes.push(format!("~ text {:?}", new.summary))
    }
    let status = if old.page.url != new.page.url || old.page.title != new.page.title {
        new.header()
    } else {
        format!("[Delta] [scroll: {}/{}]", new.page.y, new.page.max_y)
    };
    changes.insert(0, status);
    Some(changes.join("\n"))
}
pub(crate) fn render(old: Option<&Snapshot>, new: &Snapshot) -> BrowserOutput {
    let diff = old.and_then(|s| patch(s, new));
    let delta = diff.is_some();
    let text = diff.unwrap_or_else(|| {
        let mut lines = vec![new.header()];
        lines.extend(new.nodes.iter().map(|n| n.line.clone()));
        if !new.summary.is_empty() {
            lines.push(format!("[Text] {:?}", new.summary))
        }
        lines.join("\n")
    });
    BrowserOutput {
        raw_tokens: new.raw,
        emitted_tokens: estimate_tokens(&text),
        text,
        delta,
        ..Default::default()
    }
}
