use crate::{App, auth::Session, crypto, db::now, error::*};
use axum::{
    Json, Router,
    extract::{ConnectInfo, Path, State},
    http::{HeaderMap, StatusCode, header::HOST, uri::Authority},
    routing::{delete, get, post},
};
use negiko_protocol::NodeSummary;
use rand::{Rng, rngs::OsRng};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    time::{Duration, Instant},
};
use uuid::Uuid;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/nodes/pair/create", post(create))
        .route("/nodes/pair/claim", post(claim))
        .route("/nodes", get(list))
        .route("/nodes/{id}", delete(remove))
}

const TTL: Duration = Duration::from_secs(300);
#[derive(Default)]
pub struct Pairing {
    codes: HashMap<String, (String, Instant)>,
    attempts: HashMap<IpAddr, (u32, Instant)>,
}

impl Pairing {
    fn issue(&mut self, uid: String) -> Result<String> {
        let time = Instant::now();
        self.codes.retain(|_, (_, expires)| *expires > time);
        if self
            .codes
            .values()
            .filter(|(owner, _)| owner == &uid)
            .count()
            >= 10
        {
            return Err(Error(StatusCode::TOO_MANY_REQUESTS, "too_many_codes"));
        }
        for _ in 0..32 {
            let code = format!("{:06}", OsRng.gen_range(0..1_000_000));
            if !self.codes.contains_key(&code) {
                self.codes.insert(code.clone(), (uid, time + TTL));
                return Ok(code);
            }
        }
        Err(INTERNAL)
    }

    fn consume(&mut self, ip: IpAddr, code: &str) -> Result<String> {
        let time = Instant::now();
        self.attempts.retain(|_, (_, until)| *until > time);
        let (count, _) = self.attempts.entry(ip).or_insert((0, time + TTL));
        if *count >= 10 {
            return Err(Error(StatusCode::TOO_MANY_REQUESTS, "too_many_attempts"));
        }
        let Some((uid, _)) = self.codes.remove(code).filter(|(_, until)| *until > time) else {
            *count += 1;
            return Err(INVALID);
        };
        Ok(uid)
    }
}

async fn create(State(app): State<App>, s: Session) -> Result<Json<Value>> {
    let code = app.pairing.lock().await.issue(s.user.id)?;
    Ok(Json(
        json!({"code":code,"expires_at_ms":now()+TTL.as_millis() as i64}),
    ))
}

#[derive(Deserialize)]
struct Claim {
    code: String,
    display_name: String,
    os_info: String,
}

async fn claim(
    State(app): State<App>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(c): Json<Claim>,
) -> Result<Json<Value>> {
    let url = if let Some(url) = &app.bridge_url {
        url.clone()
    } else {
        let host = headers
            .get(HOST)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<Authority>().ok())
            .ok_or(INVALID)?;
        if host.as_str().contains('@') {
            return Err(INVALID);
        }
        let scheme = if headers
            .get("x-forwarded-proto")
            .is_some_and(|v| v == "https")
        {
            "wss"
        } else {
            "ws"
        };
        format!("{scheme}://{host}/api/v1/bridge")
    };
    if c.display_name.trim().is_empty() || c.display_name.len() > 256 || c.os_info.len() > 1024 {
        return Err(INVALID);
    }
    let uid = app.pairing.lock().await.consume(addr.ip(), &c.code)?;
    let node_id = format!("node_{}", Uuid::new_v4());
    let token = crypto::token("ngk_node_");
    sqlx::query(
        "INSERT INTO paired_nodes(node_id, owner_user_id, display_name, os_info,
         device_token_hash)
         VALUES(?, ?, ?, ?, ?)",
    )
    .bind(&node_id)
    .bind(uid)
    .bind(c.display_name)
    .bind(c.os_info)
    .bind(crypto::digest(&token))
    .execute(&app.db)
    .await?;
    Ok(Json(
        json!({"node_id":node_id,"device_token":token,"bridge_ws_url":url}),
    ))
}

async fn list(State(app): State<App>, s: Session) -> Result<Json<Vec<NodeSummary>>> {
    crate::cloud::ensure(&app, &s.user.id).await?;
    Ok(Json(
        app.relay
            .lock()
            .await
            .summaries(&app.db, &s.user.id)
            .await?,
    ))
}

async fn remove(State(app): State<App>, s: Session, Path(id): Path<String>) -> Result<StatusCode> {
    let mut relay = app.relay.lock().await;
    let status = deleted(
        sqlx::query("DELETE FROM paired_nodes WHERE node_id=? AND owner_user_id=?")
            .bind(&id)
            .bind(&s.user.id)
            .execute(&app.db)
            .await?,
    )?;
    relay.detach(&id);
    relay.presence(&app.db, &s.user.id).await?;
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_codes_and_replays_fail_closed() {
        let mut pairing = Pairing::default();
        let ip = IpAddr::from([127, 0, 0, 1]);
        pairing
            .codes
            .insert("000000".into(), ("a".into(), Instant::now()));
        assert!(pairing.consume(ip, "000000").is_err());
        let code = pairing.issue("b".into()).unwrap();
        assert_eq!(pairing.consume(ip, &code).unwrap(), "b");
        assert!(pairing.consume(ip, &code).is_err());
    }
}
