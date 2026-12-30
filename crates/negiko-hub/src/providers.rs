use crate::{
    App,
    auth::{Admin, Session},
    error::*,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get, post},
};
use negiko_protocol::{
    AnthropicAuthStyle, ModelDescriptor, ProviderProbe, ProviderProfile, ProviderScope,
    PublicProviderInfo, WireProtocol,
};
use serde::Deserialize;
use sqlx::{Row, sqlite::SqliteRow, types::Json as DbJson};
use std::collections::BTreeMap;
use uuid::Uuid;

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/providers", get(list))
        .route("/providers/personal", post(personal))
        .route(
            "/providers/personal/{id}",
            delete(remove_personal)
                .put(edit_personal)
                .get(personal_endpoint),
        )
        .route("/admin/providers/shared", post(shared))
        .route(
            "/admin/providers/shared/{id}",
            delete(remove_shared).put(edit_shared).get(shared_endpoint),
        )
        .route("/providers/probe", post(probe))
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Model {
    Id(String),
    Descriptor(ModelDescriptor),
}

#[derive(Deserialize)]
pub struct ProviderInput {
    #[serde(alias = "provider_id")]
    pub id: Option<String>,
    #[serde(alias = "display_name")]
    pub name: String,
    pub protocol: WireProtocol,
    pub base_url: String,
    pub api_key: Option<String>,
    #[serde(default)]
    pub extra_headers: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub auth_style: AnthropicAuthStyle,
    #[serde(default)]
    pub models: Vec<Model>,
    pub enabled: Option<bool>,
}

// Scope and owner are never taken from JSON. Only startup config can read env.
pub(crate) async fn store(
    app: &App,
    owner: Option<&str>,
    input: ProviderInput,
) -> Result<PublicProviderInfo> {
    let url = reqwest::Url::parse(&input.base_url).map_err(|_| INVALID)?;
    let key = input.api_key.filter(|k| !k.trim().is_empty());
    let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
    if id.is_empty()
        || id.contains('/')
        || input.name.trim().is_empty()
        || !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(INVALID);
    }
    let models: Vec<_> = input
        .models
        .into_iter()
        .map(|m| match m {
            Model::Id(id) => ModelDescriptor {
                id,
                ..Default::default()
            },
            Model::Descriptor(d) => d,
        })
        .collect();
    let badge = if owner.is_none() {
        ProviderScope::ServerShared
    } else {
        ProviderScope::UserPersonal
    };
    // Serialize read/merge/write so an omitted key cannot roll back a concurrent rotation.
    let mut tx = app.db.begin_with("BEGIN IMMEDIATE").await?;
    let existing = sqlx::query(
        "SELECT encrypted_api_key, extra_headers_json
         FROM providers
         WHERE id=? AND scope=json_extract(?,'$') AND owner_user_id IS ?",
    )
    .bind(&id)
    .bind(DbJson(badge))
    .bind(owner)
    .fetch_optional(&mut *tx)
    .await?;
    let encrypted = match key {
        Some(k) => app.vault.seal(&format!("key:{id}"), k.as_bytes())?,
        None => existing
            .as_ref()
            .ok_or(INVALID)?
            .try_get("encrypted_api_key")?,
    };
    let headers = match (input.extra_headers, existing) {
        (None, Some(row)) => row.try_get("extra_headers_json")?,
        (headers, _) => app.vault.seal(
            &format!("headers:{id}"),
            &serde_json::to_vec(&headers.unwrap_or_default())?,
        )?,
    };
    let result = sqlx::query(
        "INSERT INTO providers(id, scope, owner_user_id, name, protocol, base_url,
         encrypted_api_key, extra_headers_json, auth_style, models_json, enabled)
         VALUES(?, json_extract(?,'$'), ?, ?, json_extract(?,'$'), ?, ?, ?,
         json_extract(?,'$'), ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, protocol=excluded.protocol,
         base_url=excluded.base_url,
         encrypted_api_key=excluded.encrypted_api_key,
         extra_headers_json=excluded.extra_headers_json,
         auth_style=excluded.auth_style, models_json=excluded.models_json,
         enabled=excluded.enabled
         WHERE providers.scope=excluded.scope
         AND providers.owner_user_id IS excluded.owner_user_id",
    )
    .bind(&id)
    .bind(DbJson(badge))
    .bind(owner)
    .bind(&input.name)
    .bind(DbJson(input.protocol))
    .bind(input.base_url)
    .bind(encrypted)
    .bind(headers)
    .bind(DbJson(input.auth_style))
    .bind(DbJson(&models))
    .bind(input.enabled.unwrap_or(true))
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() == 0 {
        return Err(CONFLICT);
    }
    tx.commit().await?;
    Ok(PublicProviderInfo {
        provider_id: id,
        display_name: input.name,
        protocol: input.protocol,
        models,
        badge,
    })
}

fn public(row: &SqliteRow) -> Result<PublicProviderInfo> {
    Ok(PublicProviderInfo {
        provider_id: row.try_get("id")?,
        display_name: row.try_get("name")?,
        protocol: row.try_get::<DbJson<_>, _>("wire")?.0,
        models: row.try_get::<DbJson<_>, _>("models_json")?.0,
        badge: row.try_get::<DbJson<_>, _>("badge")?.0,
    })
}

async fn list(State(app): State<App>, s: Session) -> Result<Json<Vec<PublicProviderInfo>>> {
    let rows = sqlx::query(
        "SELECT id, name, json_quote(protocol) wire, models_json, json_quote(scope) badge
         FROM providers
         WHERE enabled=1 AND (scope='shared' OR owner_user_id=?)
         ORDER BY scope DESC, id",
    )
    .bind(s.user.id)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(rows.iter().map(public).collect::<Result<_>>()?))
}

pub(crate) async fn resolve(app: &App, uid: &str, id: &str) -> Result<ProviderProfile> {
    let row = sqlx::query(
        "SELECT *, json_quote(protocol) wire, json_quote(scope) badge,
         json_quote(auth_style) style
         FROM providers
         WHERE id=? AND enabled=1 AND (scope='shared' OR owner_user_id=?)",
    )
    .bind(id)
    .bind(uid)
    .fetch_optional(&app.db)
    .await?
    .ok_or(FORBIDDEN)?;
    let info = public(&row)?;
    let key = app
        .vault
        .open(&format!("key:{id}"), row.try_get("encrypted_api_key")?)?;
    let headers = app
        .vault
        .open(&format!("headers:{id}"), row.try_get("extra_headers_json")?)?;
    Ok(ProviderProfile {
        provider_id: info.provider_id,
        display_name: info.display_name,
        scope: info.badge,
        owner_user_id: row.try_get("owner_user_id")?,
        protocol: info.protocol,
        base_url: row.try_get("base_url")?,
        api_key: Some(String::from_utf8(key).map_err(|_| INTERNAL)?),
        extra_headers: serde_json::from_slice(&headers)?,
        auth_style: row.try_get::<DbJson<_>, _>("style")?.0,
        models: info.models,
        daily_requests_per_user: None,
        daily_tokens_per_user: None,
    })
}

async fn personal(
    s: Session,
    State(app): State<App>,
    Json(input): Json<ProviderInput>,
) -> Result<Json<PublicProviderInfo>> {
    Ok(Json(store(&app, Some(&s.user.id), input).await?))
}

async fn shared(
    _: Admin,
    State(app): State<App>,
    Json(input): Json<ProviderInput>,
) -> Result<Json<PublicProviderInfo>> {
    Ok(Json(store(&app, None, input).await?))
}

async fn remove_personal(
    s: Session,
    State(app): State<App>,
    Path(id): Path<String>,
) -> Result<StatusCode> {
    deleted(
        sqlx::query("DELETE FROM providers WHERE id=? AND scope='personal' AND owner_user_id=?")
            .bind(id)
            .bind(s.user.id)
            .execute(&app.db)
            .await?,
    )
}

async fn remove_shared(
    _: Admin,
    State(app): State<App>,
    Path(id): Path<String>,
) -> Result<StatusCode> {
    deleted(
        sqlx::query("DELETE FROM providers WHERE id=? AND scope='shared'")
            .bind(id)
            .execute(&app.db)
            .await?,
    )
}

fn with_id(mut input: ProviderInput, id: String) -> Result<ProviderInput> {
    if input.id.as_ref().is_some_and(|body| body != &id) {
        return Err(INVALID);
    }
    input.id = Some(id);
    Ok(input)
}
async fn edit_personal(
    s: Session,
    app: State<App>,
    Path(id): Path<String>,
    Json(input): Json<ProviderInput>,
) -> Result<Json<PublicProviderInfo>> {
    personal(s, app, Json(with_id(input, id)?)).await
}
async fn edit_shared(
    admin: Admin,
    app: State<App>,
    Path(id): Path<String>,
    Json(input): Json<ProviderInput>,
) -> Result<Json<PublicProviderInfo>> {
    shared(admin, app, Json(with_id(input, id)?)).await
}

async fn probe(
    s: Session,
    State(app): State<App>,
    body: std::result::Result<Json<ProviderProbe>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<serde_json::Value>> {
    // Axum's default rejection may contain an offending value from a secret field.
    let Json(input) = body.map_err(|_| INVALID)?;
    let stored = if let Some(id) = input.provider_id.as_deref().filter(|id| !id.is_empty()) {
        let p = resolve(&app, &s.user.id, id).await?;
        // A shared key (including custom credential headers) must never be directed to a user's URL.
        if p.scope == ProviderScope::ServerShared && s.user.role != "admin" && input.has_overrides()
        {
            return Err(FORBIDDEN);
        }
        Some(p)
    } else {
        None
    };
    let profile = input.profile(stored).ok_or(INVALID)?;
    let key = profile.api_key.as_deref().ok_or(INVALID)?;
    let models = app
        .llm
        .discover_models(&profile, key)
        .await
        .map_err(|_| Error(StatusCode::BAD_GATEWAY, "model_discovery_failed"))?;
    Ok(Json(serde_json::json!({"models":models})))
}

async fn endpoint(app: &App, id: String, owner: Option<String>) -> Result<Json<(String, String)>> {
    Ok(Json(
        sqlx::query_as(
            "SELECT base_url,auth_style FROM providers WHERE id=? AND owner_user_id IS ?",
        )
        .bind(id)
        .bind(owner)
        .fetch_one(&app.db)
        .await?,
    ))
}
async fn personal_endpoint(
    s: Session,
    State(app): State<App>,
    Path(id): Path<String>,
) -> Result<Json<(String, String)>> {
    endpoint(&app, id, Some(s.user.id)).await
}
async fn shared_endpoint(
    _: Admin,
    State(app): State<App>,
    Path(id): Path<String>,
) -> Result<Json<(String, String)>> {
    endpoint(&app, id, None).await
}
