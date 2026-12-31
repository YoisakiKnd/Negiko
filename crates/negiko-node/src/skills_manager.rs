use crate::{
    NodeHandle, Op, sandbox,
    settings_store::{load, save},
};
use anyhow::{Context, Result, bail, ensure};
use cap_std::{ambient_authority, fs::Dir};
use negiko_protocol::{PromptTemplate, SkillEntry};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Header {
    name: String,
    description: String,
}

fn header(text: &str) -> Header {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next() != Some("---") {
        return Header::default();
    }
    let yaml = lines
        .take_while(|line| line.trim_end() != "---")
        .collect::<Vec<_>>()
        .join("\n");
    serde_yaml_ng::from_str(&yaml).unwrap_or_default()
}
fn valid(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}
fn home() -> Result<PathBuf> {
    std::env::home_dir().context("no home directory")
}
const PERSONAL: &str = ".agents/skills";

pub(crate) struct Document {
    pub entry: SkillEntry,
    pub content: String,
    pub workspace: Option<String>,
}

fn scan(
    root: &Path,
    folder: &str,
    source: &str,
    disabled: &BTreeSet<String>,
    docs: &mut Vec<Document>,
) -> Result<()> {
    let dir = Dir::open_ambient_dir(root, ambient_authority())?;
    let base = Path::new(folder);
    if sandbox::check_path(&dir, base).is_err() || !dir.is_dir(base) {
        return Ok(());
    }
    for entry in dir.read_dir(base)?.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let path = base.join(&name).join("SKILL.md");
        let Ok(Some((content, false))) = sandbox::read(&dir, &path) else {
            continue;
        };
        let meta = header(&content);
        let id = format!("{source}:{name}");
        docs.push(Document {
            entry: SkillEntry {
                enabled: !disabled.contains(&id),
                id,
                name: if meta.name.is_empty() {
                    name
                } else {
                    meta.name
                },
                description: meta.description,
                source: source.into(),
                path: root.join(path).display().to_string(),
            },
            content,
            workspace: (source == "project").then(|| root.display().to_string()),
        });
    }
    Ok(())
}

impl NodeHandle {
    pub(crate) fn discover(&self, projects: &[PathBuf]) -> Result<Vec<Document>> {
        let disabled = load(&self.0.intel.dir.join("disabled_skills.json"))?.unwrap_or_default();
        let mut docs = Vec::new();
        let home = home()?;
        for (folder, source) in [
            (PERSONAL, "personal"),
            (".claude/skills", "claude"),
            (".codex/skills", "codex"),
        ] {
            scan(&home, folder, source, &disabled, &mut docs)?;
        }
        for root in projects {
            if !root.is_dir() || !root.canonicalize().is_ok_and(|path| path == *root) {
                continue;
            }
            scan(root, PERSONAL, "project", &disabled, &mut docs)?;
        }
        docs.sort_by(|a, b| a.entry.id.cmp(&b.entry.id));
        Ok(docs)
    }
    pub(crate) fn skills(&self, op: Op) -> Result<Op> {
        let store = &self.0.intel;
        let _guard = store.skills_lock.lock().unwrap();
        let disabled = store.dir.join("disabled_skills.json");
        let projects = match &op {
            Op::SkillsList { workspace: Some(w) }
            | Op::SkillsRead {
                workspace: Some(w), ..
            } => vec![self.cwd(w)?],
            _ => vec![],
        };
        match op {
            Op::SkillsList { .. } => (),
            Op::SkillsRead { id, .. } => {
                let doc = self
                    .discover(&projects)?
                    .into_iter()
                    .find(|d| d.entry.id == id)
                    .context("skill not found")?;
                return Ok(Op::SkillsContent {
                    id,
                    content: doc.content,
                    path: doc.entry.path,
                });
            }
            Op::SkillsToggle { id, enabled } => {
                ensure!(
                    id.split_once(':').is_some_and(|(source, name)| matches!(
                        source,
                        "personal" | "claude" | "codex" | "project"
                    ) && !name.is_empty()
                        && !name.contains(['/', '\\'])),
                    "invalid skill ID"
                );
                let mut ids: BTreeSet<String> = load(&disabled)?.unwrap_or_default();
                if enabled {
                    ids.remove(&id);
                } else {
                    ids.insert(id);
                }
                save(&disabled, &ids)?;
                return Ok(Op::Ack);
            }
            Op::SkillsUpsert {
                name,
                description,
                body,
            } => {
                ensure!(valid(&name), "invalid personal skill name");
                let dir = Dir::open_ambient_dir(home()?, ambient_authority())?;
                let file = Path::new(PERSONAL).join(&name).join("SKILL.md");
                let yaml = serde_yaml_ng::to_string(&Header { name, description })?;
                sandbox::write_with_limit(
                    &dir,
                    &file,
                    &format!("---\n{yaml}---\n{body}"),
                    256 * 1024,
                )?;
            }
            Op::SkillsDelete { name } => {
                ensure!(valid(&name), "invalid personal skill name");
                let dir = Dir::open_ambient_dir(home()?, ambient_authority())?;
                let folder = Path::new(PERSONAL).join(&name);
                let file = folder.join("SKILL.md");
                sandbox::check_path(&dir, &file)?;
                dir.remove_file(file)?;
                // Never recursively remove adjacent user assets.
                let _ = dir.remove_dir(folder);
                let mut ids: BTreeSet<String> = load(&disabled)?.unwrap_or_default();
                if ids.remove(&format!("personal:{name}")) {
                    save(&disabled, &ids)?;
                }
            }
            _ => return prompts(&store.dir.join("prompt_templates.json"), op),
        }
        Ok(Op::SkillsEntries {
            skills: self
                .discover(&projects)?
                .into_iter()
                .map(|doc| doc.entry)
                .collect(),
            personal_dir: home()?.join(PERSONAL).display().to_string(),
        })
    }
}

fn prompts(path: &Path, op: Op) -> Result<Op> {
    let existing: Option<Vec<PromptTemplate>> = load(path)?;
    let write = existing.is_none() || !matches!(op, Op::PromptsList);
    let mut templates = existing.unwrap_or_else(seed);
    match op {
        Op::PromptsList => (),
        Op::PromptsUpsert { template } => {
            ensure!(
                !template.id.trim().is_empty() && !template.title.trim().is_empty(),
                "missing prompt ID or title"
            );
            if let Some(old) = templates.iter_mut().find(|t| t.id == template.id) {
                *old = template;
            } else {
                templates.push(template);
            }
        }
        Op::PromptsDelete { id } => templates.retain(|t| t.id != id),
        _ => bail!("not a prompt request"),
    }
    if write {
        save(path, &templates)?;
    }
    Ok(Op::PromptsEntries { templates })
}
fn seed() -> Vec<PromptTemplate> {
    [
        ("arch-planner", "Architecture decision record", "Architecture", "Trace one representative request through the current system, citing file paths and ownership boundaries. Identify the constraints that actually drive the decision. Compare two feasible designs and doing nothing on failure isolation, migration cost and observability. Recommend one; show the interface, a reversible rollout in independent slices, and the measurement that would make you reconsider."),
        ("ui-craft", "Interaction and visual design review", "Design", "Walk through the primary task as a first-time user. Sketch the hierarchy and focus order before changing layout. Use existing design tokens and component patterns. Specify concise copy and transitions for empty, loading, offline, error and success states. Verify keyboard-only use, contrast, reduced motion and narrow screens. Report the highest-impact friction first with concrete before/after examples."),
        ("security-auditor", "Trust boundary audit", "Security", "Map each untrusted input to its authorization check and sensitive sink. Review default privileges, secret lifetime, path containment, error disclosure and cancellation. Distinguish verified findings from hypotheses. For each finding cite the exact code, affected principal, preconditions and impact; propose the smallest defensive fix and a regression test. Do not expose credentials or run destructive tests."),
        ("rust-refactor", "Behavior-preserving Rust refactor", "Engineering", "Document the public contract and pin edge cases with tests first. Trace ownership, allocation and lock lifetimes across await points. Prefer a simpler type or borrowed view over cloning or adding a trait. Refactor in reviewable steps without unsafe code or public API drift. Run targeted tests, rustfmt and Clippy; include measurements for any performance claim and call out residual risks."),
    ].into_iter().map(|(id,title,category,content)| PromptTemplate {id:id.into(), title:title.into(), category:category.into(),content:content.into(),pinned:false}).collect()
}
