use crate::{App, auth::Session, error::*};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::get,
};
use negiko_protocol::{SavedStudioTurn, StudioSessionRecord as Record};
use sqlx::types::Json as DbJson;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/studio/sessions", get(list).post(upsert))
        .route("/studio/sessions/{id}", get(read).delete(remove))
}

async fn list(State(app): State<App>, s: Session) -> Result<Json<Vec<DbJson<Record>>>> {
    Ok(Json(sqlx::query_scalar("SELECT summary_json FROM studio_sessions WHERE owner_user_id=? ORDER BY updated_at DESC")
        .bind(s.user.id).fetch_all(&app.db).await?))
}

async fn upsert(
    State(app): State<App>,
    s: Session,
    Json(session): Json<Record>,
) -> Result<Json<Record>> {
    let (summary, turns) = session.into_parts().map_err(|_| INVALID)?;
    sqlx::query("INSERT INTO studio_sessions(owner_user_id,id,summary_json,turns_json,updated_at)
        VALUES(?,?,?,?,?) ON CONFLICT(owner_user_id,id) DO UPDATE SET
        summary_json=excluded.summary_json, turns_json=excluded.turns_json, updated_at=excluded.updated_at")
        .bind(s.user.id).bind(&summary.id).bind(DbJson(&summary)).bind(DbJson(turns)).bind(summary.updated_at_ms)
        .execute(&app.db).await?;
    Ok(Json(summary))
}

async fn read(State(app): State<App>, s: Session, Path(id): Path<String>) -> Result<Json<Record>> {
    let (DbJson(mut session), DbJson(turns)): (DbJson<Record>, DbJson<Vec<SavedStudioTurn>>) =
        sqlx::query_as(
            "SELECT summary_json, turns_json FROM studio_sessions WHERE owner_user_id=? AND id=?",
        )
        .bind(s.user.id)
        .bind(id)
        .fetch_one(&app.db)
        .await?;
    session.turns = turns;
    Ok(Json(session))
}

async fn remove(State(app): State<App>, s: Session, Path(id): Path<String>) -> Result<StatusCode> {
    deleted(
        sqlx::query("DELETE FROM studio_sessions WHERE owner_user_id=? AND id=?")
            .bind(s.user.id)
            .bind(id)
            .execute(&app.db)
            .await?,
    )
}
