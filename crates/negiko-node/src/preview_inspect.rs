//! Local-only source hints. A DOM hint never grants permission to read a path.
use crate::{NodeHandle, Op, sandbox};
use anyhow::{Result, bail};
use cap_std::{ambient_authority, fs::Dir};
use negiko_protocol::{PickedElementContext, PreviewFileMatch};
use std::path::{Path, PathBuf};

const MAX_FILES: usize = 1500;
const MAX_BYTES: usize = 512 * 1024;
const SKIP: &[&str] = &[".git", "node_modules", "target", ".nsh", ".negiko"];

fn source_file(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|s| s.to_str()),
        Some("tsx" | "jsx" | "ts" | "vue" | "svelte" | "html" | "rs")
    )
}

fn source_hint(root: &Path, hint: &str) -> Option<(PathBuf, u32)> {
    let (name, line) = hint.trim().rsplit_once(':')?;
    let path = sandbox::relative(root, name.strip_prefix("file://").unwrap_or(name)).ok()?;
    let line = line.parse().ok()?;
    (line > 0 && source_file(path) && !path.iter().any(|p| SKIP.iter().any(|s| p == *s)))
        .then(|| (path.to_owned(), line))
}

fn short(s: &str, max: usize) -> &str {
    &s[..s.floor_char_boundary(max)]
}

fn attributes<'a>(line: &'a str, name: &'static str) -> impl Iterator<Item = &'a str> {
    line.match_indices(name).filter_map(move |(pos, _)| {
        if pos > 0 && !line[..pos].ends_with(char::is_whitespace) {
            return None;
        }
        let value = line[pos + name.len()..]
            .trim_start()
            .strip_prefix('=')?
            .trim_start()
            .trim_start_matches('{')
            .trim_start();
        let quote = value.chars().next()?;
        if !matches!(quote, '\'' | '"' | '\x60') {
            return None;
        }
        Some(value[1..].split_once(quote)?.0)
    })
}

fn score(line: &str, context: &PickedElementContext) -> u32 {
    let mut score = 0;
    if let Some(id) = context.element_id.as_deref().filter(|v| !v.is_empty())
        && line.contains(id)
        && ["id", "testID", "data-testid"]
            .into_iter()
            .any(|key| attributes(line, key).any(|value| value == id))
    {
        score += 100;
    }
    let label = context.text.trim();
    if !label.is_empty()
        && line.match_indices(label).any(|(i, _)| {
            let before = line[..i].trim_end();
            let after = line[i + label.len()..].trim_start();
            (before.is_empty() || before.ends_with(['>', '"', '\'', '\x60']))
                && (after.is_empty() || after.starts_with(['<', '"', '\'', '\x60']))
        })
    {
        score += 50;
    }
    if !context.classes.is_empty() && line.contains("class") {
        let hits = ["class", "className"]
            .into_iter()
            .flat_map(|name| attributes(line, name))
            .flat_map(str::split_whitespace)
            .filter(|word| word.len() >= 3 && context.classes.iter().take(32).any(|c| c == word))
            .take(4)
            .count();
        score += 14 * hits as u32;
    }
    if score > 0 && !context.tag.is_empty() && line.contains(&context.tag) {
        score += 3;
    }
    score
}

fn scan(
    root: &Path,
    context: &PickedElementContext,
    hint: Option<(PathBuf, u32)>,
) -> Result<Vec<PreviewFileMatch>> {
    let dir = Dir::open_ambient_dir(root, ambient_authority())?;
    let mut paths = Vec::new();
    if let Some((path, _)) = &hint {
        paths.push(path.clone());
    }
    let mut pending = vec![PathBuf::from(".")];
    // Bound traversal of directories full of irrelevant files as well as source reads.
    let mut remaining = 50_000;
    'walk: while let Some(parent) = pending.pop() {
        let Ok(entries) = dir.read_dir(&parent) else {
            continue;
        };
        let mut entries: Vec<_> = entries.take(remaining).flatten().collect();
        remaining -= entries.len();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let name = entry.file_name();
            if SKIP.iter().any(|s| name == *s) {
                continue;
            }
            let path = parent.strip_prefix(".").unwrap_or(&parent).join(name);
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                pending.push(path);
            } else if kind.is_file()
                && source_file(&path)
                && hint.as_ref().is_none_or(|(p, _)| p != &path)
            {
                paths.push(path);
                if paths.len() == MAX_FILES {
                    break 'walk;
                }
            }
        }
        if remaining == 0 {
            break;
        }
    }
    let mut ranked = Vec::new();
    for path in paths {
        if !dir
            .symlink_metadata(&path)
            .is_ok_and(|m| m.is_file() && m.len() <= MAX_BYTES as u64)
        {
            continue;
        }
        let Ok(Some((source, false))) = sandbox::read_limited(&dir, &path, MAX_BYTES) else {
            continue;
        };
        let mut best = 0;
        let mut line = 0;
        let mut snippet = "";
        for (index, raw) in source.lines().enumerate() {
            let number = index as u32 + 1;
            let priority = if hint
                .as_ref()
                .is_some_and(|(p, n)| p == &path && *n == number)
            {
                1000
            } else {
                score(raw, context)
            };
            if priority > best {
                best = priority;
                line = number;
                snippet = short(raw.trim(), 200);
                if best == 1000 {
                    break;
                }
            }
        }
        if best > 0 {
            ranked.push((
                std::cmp::Reverse(best),
                PreviewFileMatch {
                    path: path.to_string_lossy().replace('\\', "/"),
                    line,
                    snippet: snippet.into(),
                },
            ));
        }
    }
    ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.path.cmp(&b.1.path)));
    Ok(ranked.into_iter().take(3).map(|(_, m)| m).collect())
}

impl NodeHandle {
    pub(super) async fn resolve_element(&self, op: Op) -> Result<Op> {
        let Op::PreviewResolveElement {
            workspace_dir,
            tag,
            element_id,
            classes,
            text,
            dom_path,
            rect,
            data_source,
        } = op
        else {
            bail!("invalid preview request")
        };
        let root = self.cwd(&workspace_dir)?;
        tokio::task::spawn_blocking(move || {
            let mut context = PickedElementContext {
                tag,
                element_id,
                classes,
                text,
                dom_path,
                rect,
                matched_files: Vec::new(),
                prompt_snippet: String::new(),
            };
            let hint = data_source.as_deref().and_then(|s| source_hint(&root, s));
            context.matched_files = scan(&root, &context, hint)?;
            let mut selector = context.tag.clone();
            if let Some(id) = &context.element_id {
                selector.push('#');
                selector.push_str(id);
            }
            for class in context.classes.iter().take(4) {
                selector.push('.');
                selector.push_str(class);
            }
            let mut prompt = format!(
                "Picked {} {:?} {}",
                short(&selector, 120),
                short(context.text.trim(), 140),
                short(&context.dom_path, 160)
            );
            for m in &context.matched_files {
                prompt.push_str(&format!(
                    "\n{}:{} {}",
                    short(&m.path, 200),
                    m.line,
                    short(&m.snippet, 140)
                ));
            }
            context.prompt_snippet = prompt.trim().to_owned();
            Ok(Op::PreviewElementResolved { context })
        })
        .await?
    }
}
