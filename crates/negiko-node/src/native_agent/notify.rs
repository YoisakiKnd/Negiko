//! One unguessable loopback capability per PTY. Notification is one-way:
//! neither a POST nor a command hook can return an approval decision.
use anyhow::Result;
use axum::{
    Json, Router,
    extract::{ConnectInfo, DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{RngCore, rngs::OsRng};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::BTreeMap,
    net::{Ipv4Addr, SocketAddr},
};
use tokio::{net::TcpListener, sync::mpsc, task::JoinHandle};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HookState {
    WaitingApproval,
    Working,
    Idle,
    Done,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Notice {
    pub state: HookState,
    pub message: Option<String>,
}

#[derive(Clone)]
struct Channel {
    token: String,
    session: String,
    tx: mpsc::Sender<Notice>,
}

// As in negiko-browser's relay: length is public, no early exit on content.
fn authorized(peer: SocketAddr, expected: &str, supplied: &str) -> bool {
    if !peer.ip().is_loopback() || supplied.len() != expected.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in expected.bytes().zip(supplied.bytes()) {
        diff = std::hint::black_box(diff | (a ^ b));
    }
    diff == 0
}

async fn receive(
    State(channel): State<Channel>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(notice): Json<Notice>,
) -> StatusCode {
    let token = headers
        .get("authorization")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .unwrap_or_default();
    if !authorized(peer, &channel.token, token)
        || headers
            .get("x-negiko-pty-session")
            .is_some_and(|s| s.as_bytes() != channel.session.as_bytes())
    {
        return StatusCode::UNAUTHORIZED;
    }
    match channel.tx.try_send(notice) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(_) => StatusCode::SERVICE_UNAVAILABLE,
    }
}

pub struct Listener {
    pub env: BTreeMap<String, String>,
    pub notices: mpsc::Receiver<Notice>,
    server: JoinHandle<()>,
}

impl Listener {
    pub async fn bind(id: Uuid) -> Result<Self> {
        let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let mut key = [0; 32];
        OsRng.try_fill_bytes(&mut key)?;
        let token = URL_SAFE_NO_PAD.encode(key);
        let session = id.to_string();
        let env = BTreeMap::from([
            ("NEGIKO_PTY_SESSION".into(), session.clone()),
            (
                "NEGIKO_NOTIFY_URL".into(),
                format!("http://{}/notify", socket.local_addr()?),
            ),
            ("NEGIKO_NOTIFY_TOKEN".into(), token.clone()),
        ]);
        let (tx, notices) = mpsc::channel(32);
        let app = Router::new()
            .route("/notify", post(receive))
            .layer(DefaultBodyLimit::max(8192))
            .with_state(Channel { token, session, tx });
        let server = tokio::spawn(async move {
            let _ = axum::serve(
                socket,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });
        Ok(Self {
            env,
            notices,
            server,
        })
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.server.abort();
    }
}

/// Append to the local TUI's argv only; never use a remote callback, write a
/// settings file, put the token in argv, or replace an explicit user override.
/// https://code.claude.com/docs/en/cli-reference and /hooks
/// https://developers.openai.com/codex/config-advanced/#notifications
pub fn inject_hooks(agent: &str, args: &mut Vec<String>, negikod: &str) {
    let end = args.iter().position(|s| s == "--").unwrap_or(args.len());
    let flags = &args[..end];
    let pair = match agent {
        "claude" | "claude-code"
            if !flags
                .iter()
                .any(|s| s == "--settings" || s.starts_with("--settings=")) =>
        {
            // Claude command hooks run through a shell. Only a trusted helper
            // path is interpolated; event text and user prompts are never used.
            let exe = format!("'{}'", negikod.replace('\'', "'\\''"));
            let hook = |state: &str| json!([{"hooks":[{"type":"command","command":format!("{exe} notify --state {state}"),"timeout":5}]}]);
            let settings = json!({"hooks":{
                "UserPromptSubmit":hook("working"),
                "PermissionRequest":hook("waiting_approval"),
                "PostToolUse":hook("working"),
                "PostToolUseFailure":hook("working"),
                "Stop":hook("idle"),
            }});
            ["--settings".into(), settings.to_string()]
        }
        "codex"
            if !flags.iter().any(|s| {
                s.split_once('=')
                    .is_some_and(|(k, _)| k.trim_end().ends_with("notify"))
            }) =>
        {
            // Codex appends its agent-turn-complete JSON as one final argument.
            let command = toml::Value::try_from([negikod, "notify", "--state", "idle"])
                .expect("string array is valid TOML");
            ["-c".into(), format!("notify={command}")]
        }
        _ => return,
    };
    args.splice(end..end, pair);
}

#[cfg(test)]
mod tests {
    #[test]
    fn reject_remote_peer_even_with_correct_token() {
        assert!(!super::authorized(
            "192.0.2.1:5000".parse().unwrap(),
            "same",
            "same"
        ));
    }
}
