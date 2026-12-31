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
    AnthropicAuthStyle, ModelDescriptor, ProviderKeyRoute, ProviderProbe, ProviderProfile,
    ProviderScope, PublicKeyRoute, PublicProviderInfo, WireProtocol, merge_route_keys, missing_key,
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
    pub disabled: Option<bool>,
    pub pinned: Option<bool>,
    pub timeout_secs: Option<u32>,
    pub key_routes: Option<Vec<ProviderKeyRoute>>,
}

fn private_routes(
    app: &App,
    id: &str,
    encrypted: Option<Vec<u8>>,
) -> Result<Vec<ProviderKeyRoute>> {
    let Some(bytes) = encrypted else {
        return Ok(vec![]);
    };
    let clear = app.vault.open(&format!("routes:{id}"), &bytes)?;
    Ok(serde_json::from_slice(&clear)?)
}

// Scope and owner are never taken from JSON. Only startup config can read env.
pub(crate) async fn store(
    app: &App,
    owner: Option<&str>,
    input: ProviderInput,
) -> Result<PublicProviderInfo> {
    let url = reqwest::Url::parse(&input.base_url).map_err(|_| INVALID)?;
    let key = input.api_key.filter(|k| !missing_key(k));
    let id = input.id.unwrap_or_else(|| Uuid::new_v4().to_string());
    if id.is_empty()
        || input.timeout_secs.is_some_and(|n| !(1..=600).contains(&n))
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
        "SELECT encrypted_api_key, extra_headers_json, disabled, pinned, encrypted_routes, enabled
         FROM providers LEFT JOIN provider_options ON provider_id=id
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
    let (disabled, pinned, stored, enabled) = match &existing {
        Some(row) => (
            row.try_get::<Option<bool>, _>("disabled")?.unwrap_or(false),
            row.try_get::<Option<bool>, _>("pinned")?.unwrap_or(false),
            private_routes(app, &id, row.try_get("encrypted_routes")?)?,
            row.try_get::<bool, _>("enabled")?,
        ),
        None => (false, false, vec![], true),
    };
    let disabled = input.disabled.unwrap_or(disabled);
    let pinned = input.pinned.unwrap_or(pinned);
    let routes = match input.key_routes {
        Some(mut routes) => {
            let mut ids = std::collections::HashSet::new();
            if routes.iter().any(|r| {
                r.id.trim().is_empty() || r.pattern.trim().is_empty() || !ids.insert(&r.id)
            }) {
                return Err(INVALID);
            }
            merge_route_keys(&mut routes, &stored);
            routes
        }
        None => stored,
    };
    let public_routes: Vec<_> = routes.iter().map(PublicKeyRoute::from).collect();
    let encrypted_routes = app
        .vault
        .seal(&format!("routes:{id}"), &serde_json::to_vec(&routes)?)?;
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
    .bind(input.enabled.unwrap_or(enabled))
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() == 0 {
        return Err(CONFLICT);
    }
    sqlx::query("INSERT OR REPLACE INTO provider_options(provider_id, disabled, pinned, timeout_secs, public_routes, encrypted_routes) VALUES(?,?,?,?,?,?)")
        .bind(&id).bind(disabled).bind(pinned).bind(input.timeout_secs).bind(DbJson(&public_routes)).bind(encrypted_routes).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(PublicProviderInfo {
        provider_id: id,
        display_name: input.name,
        protocol: input.protocol,
        models,
        badge,
        disabled,
        pinned,
        timeout_secs: input.timeout_secs,
        key_routes: public_routes,
    })
}

fn public(row: &SqliteRow) -> Result<PublicProviderInfo> {
    Ok(PublicProviderInfo {
        provider_id: row.try_get("id")?,
        display_name: row.try_get("name")?,
        protocol: row.try_get::<DbJson<_>, _>("wire")?.0,
        models: row.try_get::<DbJson<_>, _>("models_json")?.0,
        badge: row.try_get::<DbJson<_>, _>("badge")?.0,
        disabled: row.try_get::<Option<bool>, _>("disabled")?.unwrap_or(false),
        pinned: row.try_get::<Option<bool>, _>("pinned")?.unwrap_or(false),
        timeout_secs: row.try_get("timeout_secs")?,
        key_routes: row
            .try_get::<Option<DbJson<_>>, _>("public_routes")?
            .map(|routes| routes.0)
            .unwrap_or_default(),
    })
}

async fn list(State(app): State<App>, s: Session) -> Result<Json<Vec<PublicProviderInfo>>> {
    let rows = sqlx::query(
        "SELECT id, name, json_quote(protocol) wire, models_json, json_quote(scope) badge,
         disabled, pinned, timeout_secs, public_routes
         FROM providers LEFT JOIN provider_options ON provider_id=id
         WHERE enabled=1 AND (scope='shared' OR owner_user_id=?)
         ORDER BY coalesce(pinned,0) DESC, scope DESC, id",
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
         FROM providers LEFT JOIN provider_options ON provider_id=id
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
        disabled: info.disabled,
        pinned: info.pinned,
        timeout_secs: info.timeout_secs,
        key_routes: private_routes(app, id, row.try_get("encrypted_routes")?)?,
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
