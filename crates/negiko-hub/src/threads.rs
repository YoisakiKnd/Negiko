use crate::{App, auth::Session, db::now, error::*};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::get,
};
use negiko_protocol::{CanonicalMessage, CanonicalThread, ContentBlock, Role};
use serde::{Deserialize, Serialize};
use sqlx::{Row, Sqlite, Transaction, types::Json as DbJson};
use uuid::Uuid;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/threads", get(list).post(create))
        .route("/threads/{id}", get(read).patch(rename).delete(remove))
}

#[derive(Serialize, sqlx::FromRow)]
struct Summary {
    id: String,
    title: String,
    active_provider_id: Option<String>,
    active_model: Option<String>,
    updated_at: i64,
}

#[derive(Deserialize)]
struct NewThread {
    id: Option<Uuid>,
    title: Option<String>,
    active_provider_id: Option<String>,
    active_model: Option<String>,
}

pub fn initial_title(messages: &[CanonicalMessage]) -> String {
    messages
        .iter()
        .filter(|m| m.role == Role::User)
        .flat_map(|m| &m.blocks)
        .find_map(|block| match block {
            ContentBlock::Text { text } => text.trim().lines().next(),
            _ => None,
        })
        .unwrap_or("New thread")
        .trim()
        .chars()
        .take(48)
        .collect()
}

async fn list(State(app): State<App>, s: Session) -> Result<Json<Vec<Summary>>> {
    Ok(Json(
        sqlx::query_as(
            "SELECT id, title, active_provider_id, active_model, updated_at
             FROM threads
             WHERE owner_user_id=?
             ORDER BY updated_at DESC",
        )
        .bind(s.user.id)
        .fetch_all(&app.db)
        .await?,
    ))
}

async fn create(
    State(app): State<App>,
    s: Session,
    Json(input): Json<NewThread>,
) -> Result<Json<Summary>> {
    Ok(Json(
        sqlx::query_as(
            "INSERT INTO threads(id, title, owner_user_id, active_provider_id, active_model,
             updated_at)
             VALUES(?, ?, ?, ?, ?, ?)
             RETURNING id, title, active_provider_id, active_model, updated_at",
        )
        .bind(input.id.unwrap_or_else(Uuid::new_v4).to_string())
        .bind(input.title.unwrap_or_else(|| "New thread".into()))
        .bind(s.user.id)
        .bind(input.active_provider_id)
        .bind(input.active_model)
        .bind(now())
        .fetch_one(&app.db)
        .await?,
    ))
}

async fn read(
    State(app): State<App>,
    s: Session,
    Path(id): Path<Uuid>,
) -> Result<Json<CanonicalThread>> {
    Ok(Json(load(&app, &s.user.id, id, None).await?))
}

#[derive(Deserialize)]
struct Rename {
    title: String,
}

async fn rename(
    State(app): State<App>,
    s: Session,
    Path(id): Path<Uuid>,
    Json(input): Json<Rename>,
) -> Result<Json<Summary>> {
    let title = input.title.trim();
    if title.is_empty() || title.chars().count() > 200 {
        return Err(INVALID);
    }
    let thread = sqlx::query_as(
        "UPDATE threads SET title=?, updated_at=? WHERE id=? AND owner_user_id=?
         RETURNING id, title, active_provider_id, active_model, updated_at",
    )
    .bind(title)
    .bind(now())
    .bind(id.to_string())
    .bind(s.user.id)
    .fetch_one(&app.db)
    .await?;
    Ok(Json(thread))
}

async fn remove(State(app): State<App>, s: Session, Path(id): Path<Uuid>) -> Result<StatusCode> {
    deleted(
        sqlx::query("DELETE FROM threads WHERE owner_user_id=? AND id=?")
            .bind(s.user.id)
            .bind(id.to_string())
            .execute(&app.db)
            .await?,
    )
}

pub async fn load(
    app: &App,
    uid: &str,
    id: Uuid,
    create_title: Option<&str>,
) -> Result<CanonicalThread> {
    let mut tx = app.db.begin().await?;
    let key = id.to_string();
    if let Some(title) = create_title {
        sqlx::query(
            "INSERT INTO threads(id, owner_user_id, title, updated_at)
             VALUES(?, ?, ?, ?)
             ON CONFLICT(id) DO NOTHING",
        )
        .bind(&key)
        .bind(uid)
        .bind(title)
        .bind(now())
        .execute(&mut *tx)
        .await?;
    }
    let title = sqlx::query_scalar("SELECT title FROM threads WHERE id=? AND owner_user_id=?")
        .bind(&key)
        .bind(uid)
        .fetch_one(&mut *tx)
        .await?;
    let rows = sqlx::query(
        "SELECT id, json_quote(role) role, blocks_json, created_at, model_tag
         FROM messages
         WHERE thread_id=?
         ORDER BY position",
    )
    .bind(key)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut messages = Vec::with_capacity(rows.len());
    for row in rows {
        messages.push(CanonicalMessage {
            id: Uuid::parse_str(row.try_get("id")?).map_err(|_| INTERNAL)?,
            role: row.try_get::<DbJson<_>, _>("role")?.0,
            blocks: row.try_get::<DbJson<_>, _>("blocks_json")?.0,
            created_at_ms: row.try_get("created_at")?,
            model_tag: row.try_get("model_tag")?,
        });
    }
    Ok(CanonicalThread {
        id,
        title,
        messages,
    })
}

pub async fn save(
    tx: &mut Transaction<'_, Sqlite>,
    uid: &str,
    thread: &CanonicalThread,
    from: usize,
    provider: &str,
    model: &str,
) -> Result<bool> {
    let key = thread.id.to_string();
    let result = sqlx::query(
        "UPDATE threads SET active_provider_id=?, active_model=?, updated_at=?
         WHERE owner_user_id=? AND id=?",
    )
    .bind(provider)
    .bind(model)
    .bind(now())
    .bind(uid)
    .bind(&key)
    .execute(&mut **tx)
    .await?;
    // A delete during streaming wins; never recreate or write another user's thread.
    if result.rows_affected() == 0 {
        return Ok(false);
    }
    for (pos, m) in thread.messages.iter().enumerate().skip(from) {
        sqlx::query(
            "INSERT INTO messages(id, thread_id, role, blocks_json, created_at, model_tag,
             position)
             VALUES(?, ?, json_extract(?,'$'), ?, ?, ?, ?)",
        )
        .bind(m.id.to_string())
        .bind(&key)
        .bind(DbJson(m.role))
        .bind(DbJson(&m.blocks))
        .bind(m.created_at_ms)
        .bind(&m.model_tag)
        .bind(pos as i64)
        .execute(&mut **tx)
        .await?;
    }
    Ok(true)
}
