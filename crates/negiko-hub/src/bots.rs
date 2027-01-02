use crate::{App, auth::Session, db::now, error::*};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::StatusCode,
    routing::{delete, get},
};
use serde_json::Value;
use sqlx::types::Json as DbJson;

const MAX_BOT_BODY_BYTES: usize = 10 * 1024 * 1024;
const MAX_AVATAR_DATA_URL_BYTES: usize = 512 * 1024;
const ALLOWED_AVATAR_PREFIXES: [&str; 5] = [
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/jpg;base64,",
    "data:image/webp;base64,",
    "data:image/gif;base64,",
];

fn validate_avatar_image(raw: &Value) -> bool {
    if raw.is_null() {
        return true;
    }
    let Some(s) = raw.as_str() else {
        return false;
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return true;
    }
    if trimmed.len() > MAX_AVATAR_DATA_URL_BYTES {
        return false;
    }
    let lower_prefix = trimmed
        .get(..32)
        .unwrap_or(trimmed)
        .to_ascii_lowercase();
    ALLOWED_AVATAR_PREFIXES
        .iter()
        .any(|prefix| lower_prefix.starts_with(prefix))
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/bots", get(list).post(upsert))
        .route("/bots/{id}", delete(remove))
        .layer(DefaultBodyLimit::max(MAX_BOT_BODY_BYTES))
}

async fn list(s: Session, State(app): State<App>) -> Result<Json<Vec<Value>>> {
    let rows = sqlx::query_scalar::<_, DbJson<Value>>(
        "SELECT data_json FROM bots WHERE owner_user_id=? ORDER BY updated_at DESC,id",
    )
    .bind(s.user.id)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(rows.into_iter().map(|v| v.0).collect()))
}

async fn upsert(
    s: Session,
    State(app): State<App>,
    Json(mut bot): Json<Value>,
) -> Result<Json<Value>> {
    let obj = bot.as_object_mut().ok_or(INVALID)?;
    obj.remove("owner_user_id");
    for field in ["name", "node_id", "workspace_dir"] {
        if obj
            .get(field)
            .and_then(Value::as_str)
            .is_none_or(|v| v.trim().is_empty())
        {
            return Err(INVALID);
        }
    }
    if !matches!(
        obj.get("backend").and_then(Value::as_str),
        Some("api" | "acp")
    ) {
        return Err(INVALID);
    }
    if let Some(avatar) = obj.get("avatar_image")
        && !validate_avatar_image(avatar)
    {
        return Err(INVALID);
    }
    let id = obj
        .entry("id")
        .or_insert_with(|| Value::String(uuid::Uuid::new_v4().to_string()))
        .as_str()
        .filter(|id| {
            !id.is_empty()
                && id.len() <= 128
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        })
        .ok_or(INVALID)?
        .to_owned();
    // Ownership is part of the conditional update, not a separate, racy check.
    let result = sqlx::query(
        "INSERT INTO bots(id,owner_user_id,data_json,updated_at) VALUES(?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at
         WHERE bots.owner_user_id=excluded.owner_user_id",
    )
    .bind(id)
    .bind(s.user.id)
    .bind(DbJson(&bot))
    .bind(now())
    .execute(&app.db)
    .await?;
    if result.rows_affected() == 0 {
        return Err(CONFLICT);
    }
    Ok(Json(bot))
}

async fn remove(s: Session, State(app): State<App>, Path(id): Path<String>) -> Result<StatusCode> {
    deleted(
        sqlx::query("DELETE FROM bots WHERE id=? AND owner_user_id=?")
            .bind(id)
            .bind(s.user.id)
            .execute(&app.db)
            .await?,
    )
}
