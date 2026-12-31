use crate::{
    App, auth,
    db::now,
    error::*,
    llm_gateway,
    relay::{Peer, frame},
};
use axum::{
    Router,
    extract::{
        Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::HeaderMap,
    response::Response,
    routing::get,
};
use negiko_protocol::{ControlFrame, ControlOp, NodeSummary};
use serde::Deserialize;
use std::time::Duration;
use tokio::{sync::mpsc, time::timeout};
use uuid::Uuid;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/ws", get(web))
        .route("/bridge", get(node))
}

#[derive(Deserialize)]
struct Token {
    token: Option<String>,
    resume_seq: Option<u64>,
}

fn bounded(upgrade: WebSocketUpgrade) -> WebSocketUpgrade {
    const MAX_BYTES: usize = 4 * 1024 * 1024;
    upgrade
        .max_message_size(MAX_BYTES)
        .max_frame_size(MAX_BYTES)
}

async fn web(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Token>,
    upgrade: WebSocketUpgrade,
) -> Result<Response> {
    let hash = auth::token_hash(&headers, query.token.as_deref())?;
    let session = auth::authenticate(&app, hash).await?;
    let tasks = app.tasks.clone();
    Ok(bounded(upgrade).on_upgrade(move |socket| {
        tasks.track_future(serve(
            app,
            socket,
            session.user.id,
            session.hash,
            None,
            query.resume_seq,
        ))
    }))
}

async fn node(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<Token>,
    upgrade: WebSocketUpgrade,
) -> Result<Response> {
    let hash = auth::token_hash(&headers, query.token.as_deref())?;
    let (uid, nid) =
        sqlx::query_as("SELECT owner_user_id,node_id FROM paired_nodes WHERE device_token_hash=?")
            .bind(&hash)
            .fetch_optional(&app.db)
            .await?
            .ok_or(UNAUTHORIZED)?;
    let tasks = app.tasks.clone();
    Ok(bounded(upgrade).on_upgrade(move |socket| {
        tasks.track_future(serve(app, socket, uid, hash, Some(nid), None))
    }))
}

async fn hello(socket: &mut WebSocket, nid: &str) -> Result<(String, NodeSummary)> {
    let Ok(Some(Ok(Message::Text(text)))) = timeout(Duration::from_secs(10), socket.recv()).await
    else {
        return Err(INVALID);
    };
    let f: ControlFrame = serde_json::from_str(&text).map_err(|_| INVALID)?;
    let ControlOp::NodeHello {
        node_id,
        display_name,
        os_info,
        version: 1,
        security_mode,
        agents,
        recipes,
        allowed_roots,
    } = f.payload
    else {
        return Err(INVALID);
    };
    if node_id != nid {
        return Err(FORBIDDEN);
    }
    Ok((
        f.id,
        NodeSummary {
            is_cloud_workspace: false,
            node_id,
            display_name,
            os_info,
            online: true,
            security_mode,
            agents,
            recipes,
            allowed_roots,
        },
    ))
}

async fn attach(
    app: &App,
    socket: &mut WebSocket,
    peer: &Peer,
    hash: String,
    node: Option<&str>,
    resume: Option<u64>,
) -> Result<()> {
    // Check revocation again after upgrade (and hello) in the same critical
    // section as registration. DELETE/logout cannot race a stale socket in.
    if let Some(nid) = node {
        let (id, summary) = hello(socket, nid).await?;
        let mut relay = app.relay.lock().await;
        let result = sqlx::query(
            "UPDATE paired_nodes SET display_name=?, os_info=?, last_seen_at=?
             WHERE node_id=? AND device_token_hash=?",
        )
        .bind(&summary.display_name)
        .bind(&summary.os_info)
        .bind(now())
        .bind(nid)
        .bind(hash)
        .execute(&app.db)
        .await?;
        if result.rows_affected() != 1 {
            return Err(UNAUTHORIZED);
        }
        peer.send(frame(
            &id,
            ControlOp::NodeWelcome {
                node_id: nid.into(),
                version: 1,
                heartbeat_ms: 15_000,
            },
        ));
        relay.attach(peer.clone(), summary);
        relay.presence(&app.db, &peer.uid).await?;
    } else {
        crate::cloud::ensure(app, &peer.uid).await?;
        let mut relay = app.relay.lock().await;
        auth::authenticate(app, hash.clone()).await?;
        let nodes = relay.summaries(&app.db, &peer.uid).await?;
        peer.send(frame("", ControlOp::NodePresence { nodes }));
        relay.attach_client(peer.clone(), hash, resume);
    }
    Ok(())
}

async fn serve(
    app: App,
    mut socket: WebSocket,
    uid: String,
    hash: String,
    node: Option<String>,
    resume: Option<u64>,
) {
    // Absorb short PTY bursts without unbounded buffering for stalled peers.
    let (tx, mut rx) = mpsc::channel(4096);
    let peer = Peer {
        id: Uuid::new_v4(),
        uid,
        tx,
        stop: app.stop.child_token(),
    };
    let nid = node.as_deref();
    let connection = async {
        if attach(&app, &mut socket, &peer, hash, nid, resume)
            .await
            .is_err()
        {
            return;
        }
        // A silent node should not stay online forever after network loss.
        let idle = tokio::time::sleep(Duration::from_secs(60));
        tokio::pin!(idle);
        loop {
            let msg = tokio::select! {
                _ = &mut idle, if nid.is_some() => break,
                Some(outgoing) = rx.recv() => {
                    if !matches!(timeout(Duration::from_secs(15), socket.send(outgoing)).await, Ok(Ok(()))) {
                        break;
                    }
                    continue;
                }
                incoming = socket.recv() => match incoming {
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(msg)) => msg,
                }
            };
            idle.as_mut()
                .reset(tokio::time::Instant::now() + Duration::from_secs(60));
            if dispatch(&app, &peer, nid, msg).await.is_err() {
                break;
            }
        }
    };
    tokio::select! { _=peer.stop.cancelled()=>{}, _=connection=>{} }
    peer.stop.cancel();
    {
        let mut relay = app.relay.lock().await;
        if let Some(nid) = nid {
            // An older connection must not remove a replacement's routes.
            if relay.current(nid, &peer) {
                relay.disconnect(nid);
                let _ = relay.presence(&app.db, &peer.uid).await;
            }
        } else {
            relay.remove_client(peer.id);
        }
    }
    let _ = timeout(Duration::from_secs(1), socket.send(Message::Close(None))).await;
}

async fn dispatch(app: &App, peer: &Peer, nid: Option<&str>, msg: Message) -> Result<()> {
    let text = match msg {
        Message::Binary(bytes) => {
            let relay = app.relay.lock().await;
            if let Some(nid) = nid {
                if relay.current(nid, peer) {
                    relay.stdout(peer, nid, bytes);
                }
            } else if !peer.stop.is_cancelled() {
                relay.stdin(peer, bytes);
            }
            return Ok(());
        }
        Message::Text(text) => text,
        _ => return Ok(()),
    };
    let Ok(f) = serde_json::from_str::<ControlFrame>(&text) else {
        peer.error("", "invalid_frame");
        return Ok(());
    };
    if let Some(nid) = nid {
        let mut relay = app.relay.lock().await;
        if relay.current(nid, peer) && relay.route_node(peer, nid, f) {
            relay.presence(&app.db, &peer.uid).await?;
        }
        return Ok(());
    }
    if f.target_node_id.is_some() {
        return app.relay.lock().await.route_web(&app.db, peer, &f).await;
    }
    match f.payload {
        ControlOp::NodeList => {
            let relay = app.relay.lock().await;
            let nodes = relay.summaries(&app.db, &peer.uid).await?;
            peer.send(frame(&f.id, ControlOp::NodePresence { nodes }));
        }
        ControlOp::BotTurnStart { .. } => llm_gateway::start(app, peer, f),
        ControlOp::AiAssist { .. } => llm_gateway::assist(app, peer, f),
        ControlOp::BotTurnCancel { thread_id } => llm_gateway::cancel(app, peer, &f.id, thread_id),
        _ => app.relay.lock().await.route_web(&app.db, peer, &f).await?,
    }
    Ok(())
}
