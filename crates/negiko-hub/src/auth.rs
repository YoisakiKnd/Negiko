use crate::{App, crypto, db::now, error::*};
use axum::{
    Json, Router,
    extract::{FromRequestParts, Path, State},
    http::{HeaderMap, StatusCode, header, request::Parts},
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use sqlx::{Sqlite, Transaction};
use uuid::Uuid;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        .route("/auth/me", get(me))
        .route("/auth/logout", post(logout))
        .route("/account/usage", get(account_usage))
        .route("/admin/users", get(users))
        .route("/admin/users/{id}/quota", patch(quota))
}

#[derive(Serialize, sqlx::FromRow)]
pub struct User {
    pub id: String,
    username: String,
    pub(crate) role: String,
    daily_token_quota: Option<i64>,
}

pub struct Session {
    pub user: User,
    pub hash: String,
}

pub fn token_hash(headers: &HeaderMap, query: Option<&str>) -> Result<String> {
    let token = if let Some(value) = headers.get(header::AUTHORIZATION) {
        let (scheme, token) = value
            .to_str()
            .ok()
            .and_then(|s| s.split_once(' '))
            .ok_or(UNAUTHORIZED)?;
        if !scheme.eq_ignore_ascii_case("Bearer") {
            return Err(UNAUTHORIZED);
        }
        token
    } else {
        query.ok_or(UNAUTHORIZED)?
    };
    Ok(crypto::digest(token))
}

pub async fn authenticate(app: &App, hash: String) -> Result<Session> {
    let user = sqlx::query_as(
        "SELECT u.id, username, role, daily_token_quota
         FROM users u JOIN sessions s ON s.user_id=u.id
         WHERE s.token_hash=?",
    )
    .bind(&hash)
    .fetch_optional(&app.db)
    .await?
    .ok_or(UNAUTHORIZED)?;
    Ok(Session { user, hash })
}

impl FromRequestParts<App> for Session {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self> {
        authenticate(app, token_hash(&parts.headers, None)?).await
    }
}

pub struct Admin;
impl FromRequestParts<App> for Admin {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self> {
        if Session::from_request_parts(parts, app).await?.user.role != "admin" {
            return Err(FORBIDDEN);
        }
        Ok(Self)
    }
}

async fn users(_: Admin, State(app): State<App>) -> Result<Json<Vec<User>>> {
    let users =
        sqlx::query_as("SELECT id, username, role, daily_token_quota FROM users ORDER BY username")
            .fetch_all(&app.db)
            .await?;
    Ok(Json(users))
}

#[derive(Deserialize)]
struct Credentials {
    username: String,
    password: String,
}

#[derive(Serialize)]
struct SignedIn {
    token: String,
    user: User,
}

async fn sign_in(mut tx: Transaction<'_, Sqlite>, user: User) -> Result<Json<SignedIn>> {
    let token = crypto::token("ngk_user_");
    sqlx::query("INSERT INTO sessions(token_hash,user_id,created_at) VALUES(?,?,?)")
        .bind(crypto::digest(&token))
        .bind(&user.id)
        .bind(now())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(SignedIn { token, user }))
}

// Bound Argon2's memory use independently of the number of incoming requests.
async fn password_work<T: Send + 'static>(
    app: &App,
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    let permit = app
        .password_slots
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| INTERNAL)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        work()
    })
    .await
    .map_err(|_| INTERNAL)?
}

async fn register(State(app): State<App>, Json(c): Json<Credentials>) -> Result<Json<SignedIn>> {
    let name = c.username.trim();
    if name.is_empty() || name.len() > 128 || c.password.is_empty() || c.password.len() > 4096 {
        return Err(INVALID);
    }
    let hash = password_work(&app, move || Ok(crypto::hash_password(&c.password)?)).await?;
    // The very first statement is a write. SQLite serializes bootstrap even
    // when registrations race on separate connections.
    let mut tx = app.db.begin().await?;
    let user = sqlx::query_as(
        "INSERT INTO users(id,username,password_hash,role,created_at)
         VALUES(?,?,?,CASE WHEN EXISTS(SELECT 1 FROM users) THEN 'member' ELSE 'admin' END,?)
         RETURNING id,username,role,daily_token_quota",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(name)
    .bind(hash)
    .bind(now())
    .fetch_one(&mut *tx)
    .await?;
    sign_in(tx, user).await
}

async fn login(State(app): State<App>, Json(c): Json<Credentials>) -> Result<Json<SignedIn>> {
    let (id, hash): (String, String) =
        sqlx::query_as("SELECT id,password_hash FROM users WHERE username=?")
            .bind(c.username.trim())
            .fetch_optional(&app.db)
            .await?
            .ok_or(UNAUTHORIZED)?;
    password_work(&app, move || {
        if crypto::verify_password(&c.password, &hash) {
            Ok(())
        } else {
            Err(UNAUTHORIZED)
        }
    })
    .await?;
    let mut tx = app.db.begin().await?;
    let user = sqlx::query_as("SELECT id,username,role,daily_token_quota FROM users WHERE id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    sign_in(tx, user).await
}

async fn me(s: Session) -> Json<User> {
    Json(s.user)
}

async fn account_usage(
    s: Session,
    State(app): State<App>,
) -> Result<Json<negiko_protocol::AccountUsage>> {
    let (used_raw, quota_raw): (i64, Option<i64>) = sqlx::query_as(
        "SELECT coalesce(tokens_used, 0), daily_token_quota
         FROM users
         LEFT JOIN daily_usage ON user_id = id AND day_utc = date('now')
         WHERE id = ?",
    )
    .bind(&s.user.id)
    .fetch_one(&app.db)
    .await?;
    let daily_used_tokens = u64::try_from(used_raw.max(0)).unwrap_or(0);
    let daily_token_quota = quota_raw.and_then(|q| u64::try_from(q).ok());
    let remaining_percent = daily_token_quota.map(|quota| {
        if quota == 0 {
            0.0
        } else {
            ((quota.saturating_sub(daily_used_tokens) as f64) / (quota as f64) * 100.0)
                .clamp(0.0, 100.0)
        }
    });
    let online_nodes = app.relay.lock().await.online_count(&s.user.id);
    Ok(Json(negiko_protocol::AccountUsage {
        daily_used_tokens,
        daily_token_quota,
        remaining_percent,
        online_nodes,
    }))
}

async fn logout(State(app): State<App>, s: Session) -> Result<StatusCode> {
    let relay = app.relay.lock().await;
    sqlx::query("DELETE FROM sessions WHERE token_hash=?")
        .bind(&s.hash)
        .execute(&app.db)
        .await?;
    relay.revoke(&s.hash);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Quota {
    #[serde(deserialize_with = "Deserialize::deserialize")]
    daily_token_quota: Option<i64>,
}

async fn quota(
    _: Admin,
    State(app): State<App>,
    Path(id): Path<String>,
    Json(q): Json<Quota>,
) -> Result<Json<User>> {
    if q.daily_token_quota.is_some_and(|n| n < 0) {
        return Err(INVALID);
    }
    Ok(Json(
        sqlx::query_as(
            "UPDATE users SET daily_token_quota=?
             WHERE id=?
             RETURNING id, username, role, daily_token_quota",
        )
        .bind(q.daily_token_quota)
        .bind(id)
        .fetch_one(&app.db)
        .await?,
    ))
}
