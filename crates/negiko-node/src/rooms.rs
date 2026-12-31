//! Room snapshots and node-side tool model inputs.
use crate::{NodeHandle, Origin, git_ops::git};
use anyhow::{Context, Result, bail, ensure};
use negiko_protocol::{BotRoomRecord, ControlOp as Op};
use std::{fs, path::Path};

/// Whole slug matches, in first-mention order. Don't route email addresses.
pub fn extract_room_mentions(text: &str, member_slugs: &[impl AsRef<str>]) -> Vec<String> {
    let slug = |c: char| c.is_alphanumeric() || matches!(c, '-' | '_');
    let mut mentions = Vec::new();
    for (index, tail) in text.match_indices('@') {
        if text[..index].ends_with(slug) {
            continue;
        }
        let name = text[index + tail.len()..]
            .split(|c| !slug(c))
            .next()
            .unwrap_or_default();
        if !name.is_empty()
            && let Some(member) = member_slugs
                .iter()
                .map(AsRef::as_ref)
                .find(|s| s.eq_ignore_ascii_case(name))
            && !mentions.iter().any(|s| s == member)
        {
            mentions.push(member.to_owned());
        }
    }
    mentions
}

pub fn remaining_budget(room: &BotRoomRecord) -> Option<u64> {
    room.budget_tokens
        .map(|limit| limit.saturating_sub(room.used_tokens))
}

pub fn can_start_round(room: &BotRoomRecord, completed_rounds: u32) -> bool {
    !room.paused && completed_rounds < room.max_rounds && remaining_budget(room) != Some(0)
}

fn dispatch(dir: &Path, op: Op) -> Result<Op> {
    fs::create_dir_all(dir)?;
    let path = dir.join("bot_rooms.json");
    // Lock a stable sibling: atomic replacement changes the data file's inode.
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("bot_rooms.lock"))?;
    lock.lock()?;
    ensure!(!path.is_symlink(), "invalid rooms file");
    let mut rooms: Vec<BotRoomRecord> = match fs::File::open(&path) {
        Ok(file) => serde_json::from_reader(std::io::BufReader::new(file))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(e.into()),
    };
    match op {
        Op::RoomsList => return Ok(Op::RoomsEntries { rooms }),
        Op::RoomsDelete { id } => rooms.retain(|r| r.id != id),
        Op::RoomsUpsert { room } => {
            ensure!(!room.id.trim().is_empty(), "missing room ID");
            rooms.retain(|r| r.id != room.id);
            rooms.push(room);
            rooms.sort_by_key(|r| std::cmp::Reverse(r.updated_at_ms));
        }
        _ => bail!("unsupported room operation"),
    }
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut tmp, &rooms)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(Op::RoomsEntries { rooms })
}

impl NodeHandle {
    pub(super) async fn rooms(&self, op: Op) -> Result<Op> {
        let dir = self
            .0
            .config
            .paths
            .as_ref()
            .context("rooms require a config directory")?
            .directory
            .clone();
        tokio::task::spawn_blocking(move || dispatch(&dir, op)).await?
    }

    pub(super) async fn ai_assist(&self, origin: Origin, mut op: Op) -> Result<Op> {
        let Op::AiAssist {
            kind,
            provider_id,
            cwd,
            input,
            ..
        } = &mut op
        else {
            bail!("not an assist operation")
        };
        let provider = if provider_id == "heuristic" {
            None
        } else {
            ensure!(
                origin == Origin::Local,
                "local providers are not exposed to the hub"
            );
            self.0
                .providers
                .lock()
                .unwrap()
                .iter()
                .find(|p| p.provider_id == *provider_id)
                .cloned()
        };
        if kind == "git_commit_message"
            && let Some(cwd) = cwd
        {
            let cwd = self.cwd(cwd)?;
            let root = git(&cwd, &["rev-parse", "--show-toplevel"]).await?;
            let root = self.cwd(std::str::from_utf8(&root)?.trim_end())?;
            let args = [
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--cached",
            ];
            let mut raw = git(&root, &args).await?;
            if raw.is_empty() {
                raw = git(&root, &args[..args.len() - 1]).await?;
            }
            raw.truncate(512 * 1024);
            *input = String::from_utf8_lossy(&raw).into_owned();
        }
        self.0
            .client
            .assist(provider.as_ref(), &op, None)
            .await
            .map_err(|e| match e {
                negiko_llm::LlmError::InvalidRequest(reason) => anyhow::anyhow!(reason),
                _ => anyhow::anyhow!("assist failed"),
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        Packet,
        config::{ConfigPaths, NodeConfig},
    };
    use negiko_protocol::ControlFrame;
    use serde_json::{Value, json};

    fn node(dir: &Path) -> NodeHandle {
        NodeHandle::new(NodeConfig {
            paths: Some(ConfigPaths::resolve(Some(dir.into())).unwrap()),
            allowed_roots: vec![dir.into()],
            ..Default::default()
        })
        .unwrap()
    }
    async fn call(node: &NodeHandle, payload: Value) -> Value {
        let frame: ControlFrame =
            serde_json::from_value(json!({"id":"r","payload":payload})).unwrap();
        let Packet::Control(reply) = node.request(Origin::Local, frame).await else {
            panic!()
        };
        serde_json::to_value(reply.payload).unwrap()
    }
    #[tokio::test]
    async fn rooms_persist_upsert_and_delete() {
        let dir = tempfile::tempdir().unwrap();
        let handle = node(dir.path());
        let empty = json!({"op":"rooms.entries","rooms":[]});
        assert_eq!(call(&handle, json!({"op":"rooms.list"})).await, empty);
        let mut room = json!({"id":"r","title":"foo","workspace_dir":"/work","bot_ids":["dev"],"max_rounds":2,"budget_tokens":3,"updated_at_ms":0});
        for title in ["a", "b"] {
            room["title"] = json!(title);
            let entries = call(&handle, json!({"op":"rooms.upsert","room":room})).await;
            assert_eq!(entries["rooms"].as_array().unwrap().len(), 1);
            assert_eq!(entries["rooms"][0]["title"], title);
            assert_eq!(
                call(&node(dir.path()), json!({"op":"rooms.list"})).await,
                entries
            );
        }
        let mut record: BotRoomRecord = serde_json::from_value(room).unwrap();
        assert!(can_start_round(&record, 1));
        assert!(!can_start_round(&record, 2));
        record.used_tokens = 4;
        assert!(!can_start_round(&record, 0));
        assert_eq!(
            call(&handle, json!({"op":"rooms.delete","id":"r"})).await,
            empty
        );
    }
    #[test]
    fn mentions() {
        assert_eq!(
            extract_room_mentions(
                "x@dev.test (@QA-1) @dev @qa-1 @dev2 @missing",
                &["dev", "qa-1"]
            ),
            ["qa-1", "dev"]
        );
    }
    #[tokio::test]
    async fn local_provider_edits_preserve_route_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let handle = node(dir.path());
        for key in [json!("route-secret"), json!(null), json!("••••••••")] {
            let profile=serde_json::from_value(json!({"id":"desk","name":"Desk","protocol":"openai_responses","scope":"local","base_url":"http://localhost","key_routes":[{"id":"r","pattern":"o3-*","api_key":key}]})).unwrap();
            handle.upsert_local_provider(profile).unwrap();
            assert!(
                !serde_json::to_string(&handle.public_providers())
                    .unwrap()
                    .contains("secret")
            );
            assert_eq!(
                handle.0.providers.lock().unwrap()[0].key_routes[0]
                    .api_key
                    .as_deref(),
                Some("route-secret")
            );
        }
    }

    #[tokio::test]
    async fn commit_assist_checks_root_and_prefers_index() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path();
        let handle = node(cwd);
        git(cwd, &["init"]).await.unwrap();
        fs::write(cwd.join("notes.md"), "abc").unwrap();
        git(cwd, &["add", "notes.md"]).await.unwrap();
        fs::write(cwd.join("notes.md"), "xyz").unwrap();
        let mut op = json!({"op":"ai.assist","kind":"git_commit_message","provider_id":"heuristic","model":"","cwd":cwd});
        assert_eq!(
            call(&handle, op.clone()).await["text"],
            "docs: update notes.md (+1/-0)"
        );
        git(
            cwd,
            &[
                "-c",
                "user.name=test",
                "-c",
                "user.email=test@example.org",
                "-c",
                "commit.gpgSign=false",
                "commit",
                "-m",
                "first",
            ],
        )
        .await
        .unwrap();
        assert_eq!(
            call(&handle, op.clone()).await["text"],
            "docs: update notes.md (+1/-1)"
        );
        op["cwd"] = json!(cwd.parent());
        assert_eq!(call(&handle, op).await["op"], "error");
    }
}
