//! Authenticated SSRF-safe web fetch and search endpoints for Cloud API Bots.
use crate::{App, auth::Session, error::*};
use axum::{Json, Router, extract::State, http::StatusCode, routing::post};
use negiko_llm::{FetchedPage, WebError};
use negiko_protocol::WebSearchResult;
use serde::{Deserialize, Serialize};

pub fn routes() -> Router<App> {
    Router::new()
        .route("/web/fetch", post(fetch))
        .route("/web/search", post(search))
}

#[derive(Deserialize)]
struct FetchInput {
    url: String,
}

#[derive(Deserialize)]
struct SearchInput {
    query: String,
    #[serde(default)]
    max_results: Option<u8>,
}

#[derive(Serialize)]
struct SearchOutput {
    results: Vec<WebSearchResult>,
}

fn map_web_error(err: WebError) -> Error {
    match err {
        WebError::InvalidUrl(_) => INVALID,
        WebError::Blocked(_) => Error(StatusCode::FORBIDDEN, "blocked_url"),
        WebError::TooManyRedirects | WebError::Request(_) => {
            Error(StatusCode::BAD_GATEWAY, "web_request_failed")
        }
    }
}

async fn fetch(
    _: Session,
    State(app): State<App>,
    Json(input): Json<FetchInput>,
) -> Result<Json<FetchedPage>> {
    let page = app.web.fetch_url(&input.url).await.map_err(map_web_error)?;
    Ok(Json(page))
}

async fn search(
    _: Session,
    State(app): State<App>,
    Json(input): Json<SearchInput>,
) -> Result<Json<SearchOutput>> {
    let results = app
        .web
        .web_search(&input.query, input.max_results)
        .await
        .map_err(map_web_error)?;
    Ok(Json(SearchOutput { results }))
}
