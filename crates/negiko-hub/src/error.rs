use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;

pub type Result<T> = std::result::Result<T, Error>;
#[derive(Debug)]
pub struct Error(pub StatusCode, pub &'static str);

pub const INVALID: Error = Error(StatusCode::BAD_REQUEST, "invalid_request");
pub const UNAUTHORIZED: Error = Error(StatusCode::UNAUTHORIZED, "unauthorized");
pub const FORBIDDEN: Error = Error(StatusCode::FORBIDDEN, "forbidden");
pub const MISSING: Error = Error(StatusCode::NOT_FOUND, "not_found");
pub const CONFLICT: Error = Error(StatusCode::CONFLICT, "conflict");
pub const INTERNAL: Error = Error(StatusCode::INTERNAL_SERVER_ERROR, "internal_error");

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.1)
    }
}

impl std::error::Error for Error {}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}

impl From<sqlx::Error> for Error {
    fn from(err: sqlx::Error) -> Self {
        match err {
            sqlx::Error::RowNotFound => MISSING,
            sqlx::Error::Database(e) if e.is_unique_violation() => CONFLICT,
            _ => INTERNAL,
        }
    }
}

impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        INTERNAL
    }
}

impl From<anyhow::Error> for Error {
    fn from(_: anyhow::Error) -> Self {
        INTERNAL
    }
}

pub fn deleted(rows: sqlx::sqlite::SqliteQueryResult) -> Result<StatusCode> {
    if rows.rows_affected() == 0 {
        Err(MISSING)
    } else {
        Ok(StatusCode::NO_CONTENT)
    }
}
