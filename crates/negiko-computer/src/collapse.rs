use crate::{
    AxTree, Rect,
    ax_tree::{area, intersect},
};
use anyhow::Result;
use std::{
    collections::{HashMap, HashSet, hash_map::DefaultHasher},
    hash::{Hash, Hasher},
};

fn hash(value: impl Hash) -> u64 {
    let mut h = DefaultHasher::new();
    value.hash(&mut h);
    h.finish()
}
fn compact(s: &str, max: usize) -> String {
    let mut chars = s.chars().filter(|c| !c.is_control() || c.is_whitespace());
    let raw = chars.by_ref().take(max).collect::<String>();
    let mut text = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if chars.next().is_some() {
        text.push('…')
    }
    text
}
fn kind(role: &str) -> Option<&str> {
    Some(match role {
        "AXButton" | "AXMenuButton" => "btn",
        "AXLink" => "link",
        "AXTextField" | "AXTextArea" | "AXSearchField" => "input",
        "AXComboBox" | "AXPopUpButton" => "select",
        "AXCheckBox" => "check",
        "AXRadioButton" => "radio",
        "AXSwitch" => "switch",
        "AXSlider" => "slider",
        "AXIncrementor" | "AXStepper" => "stepper",
        "AXStaticText" => "text",
        "AXHeading" => "heading",
        "AXTab" => "tab",
        "AXRow" => "row",
        "AXCell" => "cell",
        "AXSheet" => "sheet",
        "AXPopover" => "popover",
        "AXMenuItem" => "item",
        "AXMenuBarItem" => "menu",
        "AXDisclosureTriangle" => "expand",
        "AXColorWell" => "color",
        "AXImage" => "image",
        "AXCanvas" => "canvas",
        "AXWebArea" => "web",
        "AXDialog" => "dialog",
        "AXOutline" => "outline",
        _ => return None,
    })
}
#[derive(Clone)]
pub(crate) struct Control {
    pub id: String,
    pub index: usize,
    pub role: String,
    pub label: String,
    pub action_label: String,
    pub identifier: String,
    pub bounds: Rect,
    pub focused: bool,
    pub default_button: bool,
    pub line: String,
    key: u64,
    parent: u64,
}
pub(crate) struct Snapshot {
    pub pid: u32,
    pub app: String,
    pub window: u32,
    pub title: String,
    pub bounds: Rect,
    pub controls: Vec<Control>,
    pub menu: usize,
    pub score: f64,
    pub raw: u64,
    pub truncated: bool,
}
impl Snapshot {
    pub fn full(&self) -> String {
        let mut lines = vec![format!(
            "[Window] {} {:?} (pid={} window={})",
            self.app, self.title, self.pid, self.window
        )];
        if self.menu > 0 {
            lines.push(format!("[menubar: {} menus (collapsed)]", self.menu))
        }
        lines.extend(self.controls.iter().map(|c| c.line.clone()));
        if self.truncated {
            lines.push("[AX traversal truncated]".into())
        }
        if self.score < 0.18 {
            lines.push(format!("[hint: sparse AX tree (score {:.2}) — call computer_screenshot with target_ref or roi if visual inspection is needed]",self.score))
        }
        lines.join("\n")
    }
}

/// Semantic ancestry skips *all* layout-only wrappers. Ordinals are scoped to
/// siblings of the same role and identifier/title, not absolute child offsets.
pub(crate) fn collapse(tree: &AxTree, old: Option<&Snapshot>, next: &mut u64) -> Result<Snapshot> {
    let raw = negiko_toksave::estimate_tokens(&serde_json::to_string(&tree.nodes)?);
    let window = tree.window.window_id;
    let bounds = tree.window.bounds;
    let pid = tree.app.pid;
    let root = hash((pid, window));
    let mut parents = Vec::<(u64, bool)>::new();
    let mut counts = HashMap::new();
    let mut controls = Vec::new();
    let mut menu = 0;
    let prior = old.map(|s| s.controls.as_slice()).unwrap_or_default();
    let by_key: HashMap<_, _> = prior.iter().map(|c| (c.key, c)).collect();
    let mut used = HashSet::new();
    let mut coverage = 0f64;
    for (i, n) in tree.nodes.iter().enumerate() {
        let (parent, skip) = n.parent.map_or((root, false), |p| parents[p]);
        let closed = n.role == "AXMenuBar" && !n.expanded;
        let skip = skip || n.hidden || n.secure;
        parents.push((parent, skip || closed));
        if skip {
            continue;
        }
        if closed {
            menu = n
                .menu_count
                .max(tree.nodes.iter().filter(|c| c.parent == Some(i)).count());
            continue;
        }
        let Some(kind) = kind(&n.role) else { continue };
        let Some(visible) = intersect(bounds, n.bounds) else {
            continue;
        };
        let title = if n.title.is_empty() && kind == "text" {
            &n.value
        } else {
            &n.title
        };
        if title.is_empty()
            && n.value.is_empty()
            && n.identifier.is_empty()
            && matches!(kind, "text" | "image" | "cell" | "row" | "web" | "outline")
        {
            continue;
        }
        let identity = if n.identifier.is_empty() {
            title
        } else {
            &n.identifier
        };
        let base = hash((parent, &n.role, identity));
        let rank = counts.entry(base).or_insert(0usize);
        let key = hash((base, *rank));
        *rank += 1;
        let existing = by_key
            .get(&key)
            .copied()
            .filter(|p| !used.contains(&p.id))
            .or_else(|| {
                // A changing title without an AXIdentifier (e.g. Play -> Pause).
                // Require the same semantic parent, role and exact frame.
                if !n.identifier.is_empty() {
                    return None;
                }
                prior.iter().find(|p| {
                    p.parent == parent
                        && p.identifier.is_empty()
                        && p.bounds == n.bounds
                        && p.role == n.role
                        && !used.contains(&p.id)
                })
            });
        let id = existing.map(|n| n.id.clone()).unwrap_or_else(|| {
            *next += 1;
            format!("@c{next}")
        });
        used.insert(id.clone());
        let label = if title.is_empty() {
            n.identifier.clone()
        } else {
            title.clone()
        };
        let mut line = format!("{id} [{kind} {:?}", compact(&label, 96));
        if !n.value.is_empty() && n.value != label && n.checked.is_none() {
            line.push_str(&format!(" val={:?}", compact(&n.value, 120)))
        }
        for (set, flag) in [
            (n.focused, " focused"),
            (n.disabled, " disabled"),
            (n.selected, " selected"),
            (n.checked == Some(true), " checked"),
            (n.expanded, " expanded"),
            (n.default_button, " default"),
        ] {
            if set {
                line.push_str(flag)
            }
        }
        line.push(']');
        if !matches!(kind, "canvas" | "web" | "image") {
            coverage +=
                area(visible).min(16000) as f64 + if kind == "text" { 3000. } else { 16000. }
        }
        parents[i].0 = hash((parent, &id));
        // Some native controls advertise the action in AXValue or AXIdentifier
        // rather than AXTitle. Never include an input's contents in a prompt.
        let mut action_label = label.clone();
        for attr in [&n.identifier, &n.value] {
            if kind != "input" && attr != &label && crate::gate::risky(attr) {
                action_label.push(' ');
                action_label.push_str(attr);
            }
        }
        controls.push(Control {
            id,
            index: i,
            key,
            parent,
            role: n.role.clone(),
            identifier: n.identifier.clone(),
            label,
            action_label,
            bounds: n.bounds,
            focused: n.focused,
            default_button: n.default_button,
            line,
        });
    }
    Ok(Snapshot {
        pid,
        app: compact(&tree.app.name, 80),
        window,
        bounds,
        title: compact(&tree.window.title, 96),
        controls,
        menu,
        raw,
        score: (coverage / area(bounds).max(1) as f64).min(1.),
        truncated: tree.truncated,
    })
}
