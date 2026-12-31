use crate::{NodeHandle, Op, studio};
use anyhow::{Context, Result, bail, ensure};
use negiko_protocol::{GlobalSearchHit as Hit, MemoryItem};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{collections::BTreeSet, path::Path};
use uuid::Uuid;

fn open(path: &Path) -> Result<Connection> {
    let db = Connection::open(path)?;
    db.execute_batch("PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS memories(
            id TEXT UNIQUE NOT NULL, content TEXT NOT NULL, tags TEXT NOT NULL,
            workspace TEXT, source TEXT NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS recent ON memories(updated_at_ms DESC);
        CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(content, tags, workspace, content='memories');
        CREATE TRIGGER IF NOT EXISTS memory_insert AFTER INSERT ON memories BEGIN
            INSERT INTO memories_fts(rowid, content, tags, workspace) VALUES(new.rowid,new.content,new.tags,new.workspace);
        END;
        CREATE TRIGGER IF NOT EXISTS memory_delete AFTER DELETE ON memories BEGIN
            INSERT INTO memories_fts(memories_fts,rowid,content,tags,workspace) VALUES('delete',old.rowid,old.content,old.tags,old.workspace);
        END;
        CREATE TRIGGER IF NOT EXISTS memory_update AFTER UPDATE ON memories BEGIN
            INSERT INTO memories_fts(memories_fts,rowid,content,tags,workspace) VALUES('delete',old.rowid,old.content,old.tags,old.workspace);
            INSERT INTO memories_fts(rowid,content,tags,workspace) VALUES(new.rowid,new.content,new.tags,new.workspace);
        END;")?;
    Ok(db)
}

fn list(
    db: &Connection,
    query: Option<&str>,
    workspace: Option<&str>,
    limit: u32,
) -> Result<(Vec<MemoryItem>, u32)> {
    // Treat the query as literal terms, not as an FTS expression supplied by a caller.
    let terms = query
        .unwrap_or_default()
        .split_whitespace()
        .take(32)
        .map(|s| format!("\"{}\"", s.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" AND ");
    let (from, order) = if terms.is_empty() {
        (
            "FROM memories m WHERE ?1=''",
            "m.updated_at_ms DESC, m.rowid DESC",
        )
    } else {
        (
            "FROM memories_fts JOIN memories m ON m.rowid=memories_fts.rowid WHERE memories_fts MATCH ?1",
            "rank, m.updated_at_ms DESC",
        )
    };
    let filter = format!("{from} AND (?2 IS NULL OR m.workspace=?2)");
    let total = db
        .prepare_cached(&format!("SELECT count(*) {filter}"))?
        .query_row(params![terms, workspace], |row| row.get(0))?;
    let mut stmt = db.prepare_cached(&format!("SELECT m.id,m.content,m.workspace,m.tags,m.source,m.created_at_ms,m.updated_at_ms {filter} ORDER BY {order} LIMIT ?3"))?;
    let mut rows = stmt.query(params![terms, workspace, limit.min(500)])?;
    let mut items = vec![];
    while let Some(row) = rows.next()? {
        items.push(MemoryItem {
            id: row.get(0)?,
            content: row.get(1)?,
            workspace: row.get(2)?,
            tags: serde_json::from_str(&row.get::<_, String>(3)?)?,
            source: row.get(4)?,
            created_at_ms: row.get(5)?,
            updated_at_ms: row.get(6)?,
        });
    }
    Ok((items, total))
}

fn apply(db: &Connection, op: Op, source: &str) -> Result<Op> {
    match op {
        Op::MemoryList {
            query,
            workspace,
            limit,
        } => {
            let (items, total) = list(
                db,
                query.as_deref(),
                workspace.as_deref(),
                limit.unwrap_or(100),
            )?;
            return Ok(Op::MemoryEntries { items, total });
        }
        Op::MemoryUpsert {
            id,
            content,
            workspace,
            tags,
        } => {
            let id = id.unwrap_or_else(|| Uuid::new_v4().to_string());
            ensure!(
                !id.trim().is_empty() && !content.trim().is_empty(),
                "missing memory ID or content"
            );
            let now = chrono::Utc::now().timestamp_millis();
            db.execute(
                "INSERT INTO memories(id,content,tags,workspace,source,created_at_ms,updated_at_ms)
                VALUES(?1,?2,?3,?4,?5,?6,?6) ON CONFLICT(id) DO UPDATE SET
                content=excluded.content, tags=excluded.tags, workspace=excluded.workspace,
                source=excluded.source, updated_at_ms=excluded.updated_at_ms",
                params![
                    id,
                    content,
                    serde_json::to_string(&tags)?,
                    workspace,
                    source,
                    now
                ],
            )?;
        }
        Op::MemoryDelete { id } => {
            db.execute("DELETE FROM memories WHERE id=?1", [id])?;
        }
        Op::MemoryClear => {
            db.execute("DELETE FROM memories", [])?;
        }
        _ => bail!("not a memory operation"),
    }
    let (items, total) = list(db, None, None, 100)?;
    Ok(Op::MemoryEntries { items, total })
}

fn tool(db: &Connection, name: &str, mut args: Value) -> Result<String> {
    let op = match name {
        "activate_tool_group" if args["group"] == "memory" => {
            return Ok(serde_json::to_string(&negiko_protocol::memory_tools())?);
        }
        "memory_search" => "memory.list",
        "memory_save" => "memory.upsert",
        "memory_delete" => "memory.delete",
        _ => bail!("unknown memory tool"),
    };
    let args = args.as_object_mut().context("expected an object")?;
    args.insert("op".into(), op.into());
    if name == "memory_search" {
        args.entry("limit").or_insert(json!(10));
    }
    if name == "memory_save" && !args.contains_key("id") {
        args.insert("id".into(), Uuid::new_v4().to_string().into());
    }
    let reply = apply(db, serde_json::from_value(json!(args))?, "bot")?;
    if name == "memory_search" {
        Ok(serde_json::to_string(&reply)?)
    } else {
        Ok(json!({"ok":true,"id":args["id"]}).to_string())
    }
}

fn snippet(text: &str, needle: &str) -> Option<String> {
    let lower = text.to_lowercase();
    let pos = lower.find(needle)?;
    let skip = lower[..pos].chars().count().saturating_sub(56);
    Some(text.chars().skip(skip).take(200).collect())
}

impl NodeHandle {
    pub(crate) fn memory(&self, op: Op) -> Result<Op> {
        let store = &self.0.intel;
        let mut guard = store.db.lock().unwrap();
        if guard.is_none() {
            *guard = Some(open(&store.dir.join("intelligence.db"))?);
        }
        let db = guard.as_ref().unwrap();
        match op {
            Op::BotMemoryToolCall {
                name, arguments, ..
            } => Ok(match tool(db, &name, arguments) {
                Ok(content) => Op::MemoryToolOutput {
                    content,
                    is_error: false,
                },
                Err(e) => Op::MemoryToolOutput {
                    content: e.to_string(),
                    is_error: true,
                },
            }),
            Op::SearchGlobal { query, limit } => {
                let query = query.trim().to_lowercase();
                ensure!(!query.is_empty(), "empty query");
                let limit = limit.unwrap_or(50).min(500);
                let (items, _) = list(db, Some(&query), None, limit)?;
                drop(guard);
                self.global(&query, items, limit as usize)
            }
            _ => apply(db, op, "manual"),
        }
    }
    fn global(&self, query: &str, items: Vec<MemoryItem>, limit: usize) -> Result<Op> {
        let mut hits: Vec<_> = items
            .into_iter()
            .map(|item| Hit {
                kind: "memory".into(),
                id: item.id,
                title: item.content.chars().take(72).collect(),
                snippet: snippet(&item.content, query)
                    .unwrap_or_else(|| item.content.chars().take(200).collect()),
                workspace: item.workspace,
                updated_at_ms: item.updated_at_ms,
            })
            .collect();
        let dir = &self.0.intel.dir;
        let mut projects: BTreeSet<_> = self.0.config.allowed_roots.iter().cloned().collect();
        if let Op::LocalStudioSessions { sessions } =
            studio::dispatch(dir, Op::LocalStudioSessionsList)?
        {
            for summary in sessions {
                if summary.ssh_host_id.is_none()
                    && let Ok(path) = self.cwd(&summary.cwd)
                {
                    projects.insert(path);
                }
                let Ok(Op::LocalStudioSession { session }) =
                    studio::dispatch(dir, Op::LocalStudioSessionGet { id: summary.id })
                else {
                    continue;
                };
                let found = std::iter::once(session.title.as_str())
                    .chain(session.turns.iter().flat_map(|t| {
                        [t.prompt.as_str(), t.thinking.as_str(), t.text.as_str()]
                            .into_iter()
                            .chain(
                                t.tools
                                    .iter()
                                    .filter_map(|tool| tool.output_preview.as_deref()),
                            )
                    }))
                    .find_map(|text| snippet(text, query));
                if let Some(snippet) = found {
                    hits.push(Hit {
                        kind: "studio_session".into(),
                        id: session.id,
                        title: session.title,
                        snippet,
                        workspace: Some(session.cwd),
                        updated_at_ms: session.updated_at_ms,
                    });
                }
            }
        }
        for doc in self.discover(&projects.into_iter().collect::<Vec<_>>())? {
            let entry = doc.entry;
            if let Some(snippet) =
                snippet(&doc.content, query).or_else(|| snippet(&entry.name, query))
            {
                let updated_at_ms = std::fs::metadata(entry.path)
                    .and_then(|m| m.modified())
                    .map(|t| chrono::DateTime::<chrono::Utc>::from(t).timestamp_millis())
                    .unwrap_or_default();
                hits.push(Hit {
                    kind: "skill".into(),
                    id: entry.id,
                    title: entry.name,
                    snippet,
                    workspace: doc.workspace,
                    updated_at_ms,
                });
            }
        }
        hits.sort_by_key(|h| std::cmp::Reverse(h.updated_at_ms));
        hits.truncate(limit);
        Ok(Op::SearchResults { hits })
    }
}
