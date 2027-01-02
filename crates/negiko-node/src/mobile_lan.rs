//! Opt-in LAN gateway. A phone is a remote client, never a loopback operator.
use crate::{
    Core, NodeHandle, Origin, Packet,
    mobile_pairing::{MobileEnvelope, decrypt_mobile_frame, encrypt_mobile_frame},
    transport::background_request,
};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{
        DefaultBodyLimit, Query, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, StatusCode, Uri, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use negiko_protocol::{ControlFrame, ControlOp as Op};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    net::{SocketAddr, UdpSocket},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak},
};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use zeroize::Zeroize;

#[derive(Clone)]
struct Gateway {
    core: Weak<Core>,
    stop: CancellationToken,
}
impl Gateway {
    fn node(&self) -> Result<NodeHandle, StatusCode> {
        self.core
            .upgrade()
            .filter(|_| !self.stop.is_cancelled())
            .map(NodeHandle)
            .ok_or(StatusCode::SERVICE_UNAVAILABLE)
    }
}
pub(super) struct Server {
    pub addr: SocketAddr,
    stop: CancellationToken,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}
impl Server {
    pub fn start(node: &NodeHandle, port: u16) -> Result<Self> {
        let socket = std::net::TcpListener::bind((std::net::Ipv4Addr::UNSPECIFIED, port))?;
        socket.set_nonblocking(true)?;
        let listener = tokio::net::TcpListener::from_std(socket)?;
        let addr = listener.local_addr()?;
        let stop = CancellationToken::new();
        let gateway = Gateway {
            core: Arc::downgrade(&node.0),
            stop: stop.clone(),
        };
        let api = Router::new()
            .route("/api/v1/mobile/info", get(info).options(preflight))
            .route("/api/v1/mobile/claim", post(claim).options(preflight))
            .layer(DefaultBodyLimit::max(16 * 1024))
            .layer(axum::middleware::map_response(cors));
        let router = api
            .route("/ws/mobile", get(upgrade))
            .route("/manifest.webmanifest", get(manifest))
            .route("/apple-touch-icon.png", get(icon))
            .fallback(get(asset))
            .with_state(gateway);
        let done = stop.clone();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(done.cancelled_owned())
                .await;
        });
        Ok(Self { addr, stop })
    }
    pub fn urls(&self) -> Vec<String> {
        // UDP connect only consults the route table; no external packet is sent.
        let mut urls = Vec::new();
        let port = self.addr.port();
        if let Ok(s) = UdpSocket::bind("0.0.0.0:0")
            && s.connect("192.0.2.1:9").is_ok()
            && let Ok(addr) = s.local_addr()
            && !addr.ip().is_loopback()
        {
            urls.push(format!("http://{}:{port}", addr.ip()));
        }
        urls.push(format!("http://127.0.0.1:{port}"));
        urls
    }
}
async fn cors(mut response: Response) -> Response {
    let h = response.headers_mut();
    h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*".parse().unwrap());
    h.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        "GET, POST, OPTIONS".parse().unwrap(),
    );
    h.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        "content-type, authorization".parse().unwrap(),
    );
    h.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}
async fn preflight() -> StatusCode {
    StatusCode::NO_CONTENT
}
async fn info(State(gateway): State<Gateway>) -> Result<Json<Value>, StatusCode> {
    let node = gateway.node()?;
    let mobile = node.0.mobile.lock().unwrap();
    Ok(Json(
        json!({"name":node.0.config.node_name,"version":env!("CARGO_PKG_VERSION"),"node_ed25519_pubkey_b64":mobile.ed,"node_x25519_pubkey_b64":mobile.x}),
    ))
}
async fn claim(
    State(gateway): State<Gateway>,
    Json(mut body): Json<Value>,
) -> Result<Json<Op>, StatusCode> {
    let node = gateway.node()?;
    body.as_object_mut()
        .ok_or(StatusCode::BAD_REQUEST)?
        .entry("op")
        .or_insert(json!("mobile.pair_claim"));
    let op = serde_json::from_value(body).map_err(|_| StatusCode::BAD_REQUEST)?;
    node.0
        .mobile
        .lock()
        .unwrap()
        .claim(op, &node.0.config.node_name)
        .map(Json)
        .map_err(|_| StatusCode::UNAUTHORIZED)
}
async fn manifest() -> impl IntoResponse {
    let manifest = json!({
        "name":"Negiko", "short_name":"Negiko", "start_url":"/", "display":"standalone",
        "background_color":"#16161B", "theme_color":"#16161B",
        "icons":[{"src":"/apple-touch-icon.png","sizes":"128x128","type":"image/png"}]
    });
    (
        [(header::CONTENT_TYPE, "application/manifest+json")],
        manifest.to_string(),
    )
}
async fn icon() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "image/png")],
        include_bytes!("../../negiko-browser/extension/icon128.png").as_slice(),
    )
}
const META: &str = r#"<meta name="apple-mobile-web-app-capable" content="yes"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover"><link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/apple-touch-icon.png">"#;
fn discover() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.ancestors()
        .skip(1)
        .take(4)
        .chain([Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .as_path()])
        .map(|base| base.join("app/.nsh/out/Negiko"))
        .find(|p| p.join("index.html").is_file())
}
async fn asset(State(gateway): State<Gateway>, uri: Uri) -> Result<Response, StatusCode> {
    let root = gateway
        .node()?
        .0
        .mobile
        .lock()
        .unwrap()
        .config
        .static_web_dir
        .clone();
    let mut path = uri.path().strip_prefix('/').unwrap_or_default();
    if path.is_empty() {
        path = "index.html";
    }
    if path.contains(['%', '\\', ':']) || path.split('/').any(|s| matches!(s, "" | "." | "..")) {
        return Err(StatusCode::NOT_FOUND);
    }
    let mime = match path.rsplit_once('.').map(|(_, ext)| ext) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("css") => "text/css; charset=utf-8",
        Some("png") => "image/png",
        Some("nshc") => "application/octet-stream",
        _ => return Err(StatusCode::NOT_FOUND),
    };
    let path = path.to_owned();
    let data = tokio::task::spawn_blocking(move || {
        let root = root.map(PathBuf::from).or_else(discover)?;
        // Capability-relative reads also confine symlinks during path resolution.
        let dir = cap_std::fs::Dir::open_ambient_dir(root, cap_std::ambient_authority()).ok()?;
        if !dir.metadata(&path).ok()?.is_file() {
            return None;
        }
        let data = dir.read(&path).ok()?;
        if path != "index.html" {
            return Some(data);
        }
        let mut page = String::from_utf8(data).ok()?;
        let offset = page.to_ascii_lowercase().find("</head>").unwrap_or(0);
        page.insert_str(offset, META);
        Some(page.into_bytes())
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    .ok_or(StatusCode::NOT_FOUND)?;
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        data,
    )
        .into_response())
}

// One ring per authenticated device, not per connection. Shared events are
// appended at publication time, including while the device is disconnected.
#[derive(Clone, Default)]
pub(super) struct Streams(Arc<Mutex<HashMap<String, Arc<Stream>>>>);
impl Streams {
    pub fn get_or_create(&self, id: String, key: [u8; 32]) -> Arc<Stream> {
        self.0
            .lock()
            .unwrap()
            .entry(id.clone())
            .or_insert_with(|| {
                Arc::new(Stream {
                    id,
                    key,
                    ring: Mutex::default(),
                    changed: watch::channel(()).0,
                    stop: CancellationToken::new(),
                })
            })
            .clone()
    }
    pub fn revoke(&self, id: &str) {
        if let Some(stream) = self.0.lock().unwrap().remove(id) {
            stream.stop.cancel();
        }
    }
    pub fn clear(&self) {
        for (_, stream) in self.0.lock().unwrap().drain() {
            stream.stop.cancel();
        }
    }
    pub fn publish(&self, packet: &Packet) {
        for stream in self.0.lock().unwrap().values() {
            if stream.push(packet).is_err() {
                stream.stop.cancel();
            }
        }
    }
}
#[derive(Default)]
struct Ring {
    // A pending local prompt discloses its session ID. Only sessions seen
    // through shared events or an actual spawn reply are remotely routable.
    shared_acp: HashSet<uuid::Uuid>,
    seq: u64,
    frames: VecDeque<(u64, Message)>,
    bytes: usize,
    encrypted: bool,
    nonces: VecDeque<String>,
}
pub(super) struct Stream {
    id: String,
    key: [u8; 32],
    ring: Mutex<Ring>,
    changed: watch::Sender<()>,
    stop: CancellationToken,
}
impl Drop for Stream {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}
impl Stream {
    fn decode(&self, text: &str) -> Result<ControlFrame> {
        let value: Value = serde_json::from_str(text)?;
        let frame: ControlFrame = if value.get("e2ee").is_some() {
            let envelope: MobileEnvelope = serde_json::from_value(value)?;
            let bytes = decrypt_mobile_frame(&self.key, &self.id, &envelope)?;
            let frame = serde_json::from_slice(&bytes)?;
            let mut ring = self.ring.lock().unwrap();
            ensure!(!ring.nonces.contains(&envelope.nonce_b64), "repeated nonce");
            ring.nonces.push_back(envelope.nonce_b64);
            if ring.nonces.len() > 256 {
                ring.nonces.pop_front();
            }
            ring.encrypted = true;
            frame
        } else {
            ensure!(
                !self.ring.lock().unwrap().encrypted,
                "encrypted control required"
            );
            serde_json::from_value(value)?
        };
        Ok(frame)
    }
    fn push(&self, packet: &Packet) -> Result<()> {
        let mut ring = self.ring.lock().unwrap();
        let seq = ring.seq + 1;
        let message = match packet {
            // Binary frames keep the canonical 17-byte header. They advance
            // the cursor by one; each JSON control supplies an explicit seq.
            Packet::Binary(bytes) => Message::Binary(bytes.to_vec().into()),
            Packet::Control(frame) => {
                match &frame.payload {
                    Op::AcpSpawned { session_id, .. }
                    | Op::AcpEvent { session_id, .. }
                    | Op::SubagentSpawned {
                        child_session_id: session_id,
                        ..
                    } => {
                        ring.shared_acp.insert(*session_id);
                    }
                    Op::AcpClosed { session_id, .. } => {
                        ring.shared_acp.remove(session_id);
                    }
                    _ => (),
                }
                let mut data = serde_json::to_value(frame)?;
                data["seq"] = seq.into();
                if ring.encrypted {
                    let envelope =
                        encrypt_mobile_frame(&self.key, &self.id, &serde_json::to_vec(&data)?)?;
                    data = serde_json::to_value(envelope)?;
                    data["seq"] = seq.into();
                }
                Message::Text(data.to_string().into())
            }
        };
        ring.seq = seq;
        ring.bytes += size(&message);
        ring.frames.push_back((seq, message));
        while ring.frames.len() > 256 || (ring.bytes > 8 * 1024 * 1024 && ring.frames.len() > 1) {
            ring.bytes -= size(&ring.frames.pop_front().unwrap().1);
        }
        drop(ring);
        self.changed.send_replace(());
        Ok(())
    }
    fn after(&self, cursor: &mut u64) -> Result<Vec<Message>> {
        let ring = self.ring.lock().unwrap();
        let mut batch = Vec::new();
        if *cursor > ring.seq || ring.seq - *cursor > ring.frames.len() as u64 {
            batch.push(Message::Text(
                serde_json::to_string(&ControlFrame {
                    id: String::new(),
                    target_node_id: None,
                    payload: Op::Error {
                        code: "resume_gap".into(),
                        message: "request a fresh snapshot".into(),
                    },
                })?
                .into(),
            ));
            *cursor = 0;
        }
        batch.extend(
            ring.frames
                .iter()
                .filter(|(seq, _)| *seq > *cursor)
                .map(|(_, msg)| msg.clone()),
        );
        *cursor = ring.seq;
        Ok(batch)
    }
}
fn size(msg: &Message) -> usize {
    match msg {
        Message::Binary(b) => b.len(),
        Message::Text(t) => t.len(),
        _ => 0,
    }
}
#[derive(Deserialize)]
struct Connect {
    token: Option<String>,
    resume_seq: Option<u64>,
}
async fn upgrade(
    State(gateway): State<Gateway>,
    Query(query): Query<Connect>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<Response, StatusCode> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok()?.strip_prefix("Bearer "))
        .or(query.token.as_deref())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let node = gateway.node()?;
    let stream = {
        let policy = node.0.policy.borrow();
        if policy.mode == negiko_protocol::SecurityMode::LocalOnly {
            return Err(StatusCode::FORBIDDEN);
        }
        let mut mobile = node.0.mobile.lock().unwrap();
        if gateway.stop.is_cancelled() {
            return Err(StatusCode::FORBIDDEN);
        }
        mobile
            .authenticate(token, &node.0.bus.mobile_streams)
            .map_err(|_| StatusCode::UNAUTHORIZED)?
    };
    let cursor = query
        .resume_seq
        .unwrap_or_else(|| stream.ring.lock().unwrap().seq);
    Ok(ws
        .max_message_size(8 * 1024 * 1024)
        .on_upgrade(move |socket| async move {
            tokio::select! {
                biased;
                _ = gateway.stop.cancelled() => (),
                _ = stream.stop.cancelled() => (),
                _ = pump(&gateway,&stream,socket,cursor) => (),
            }
        }))
}
async fn pump(
    gateway: &Gateway,
    stream: &Stream,
    mut socket: WebSocket,
    mut cursor: u64,
) -> Result<()> {
    let mut updates = stream.changed.subscribe();
    let mut jobs = tokio::task::JoinSet::new();
    loop {
        updates.borrow_and_update();
        for message in stream.after(&mut cursor)? {
            socket.send(message).await?;
        }
        let message = tokio::select! {
            _ = updates.changed() => continue,
            Some(reply) = jobs.join_next() => {stream.push(&reply?)?;continue;},
            msg = socket.recv() => msg.context("socket closed")??,
        };
        let node = gateway.node().ok().context("gateway closed")?;
        ensure!(!stream.stop.is_cancelled(), "revoked device");
        let frame = match message {
            Message::Close(_) => return Ok(()),
            Message::Ping(_) | Message::Pong(_) => continue,
            Message::Binary(bytes) => {
                if let Err(e) = node.input(Origin::Hub, &bytes).await {
                    stream.push(&Packet::error("", e))?;
                }
                continue;
            }
            Message::Text(text) => stream.decode(&text)?,
        };
        // Never let a token alone substitute for a signed decision, including
        // raw ACP/SSH replies that the authenticated hub normally accepts.
        let denied = match &frame.payload {
            Op::MobileDecide { device_id, .. } => device_id != &stream.id,
            Op::AcpPrompt { session_id, .. }
            | Op::AcpSetMode { session_id, .. }
            | Op::AcpSetConfig { session_id, .. }
            | Op::AcpSetModel { session_id, .. }
            | Op::AcpSetThinking { session_id, .. }
            | Op::AcpCompact { session_id, .. }
            | Op::AcpClose { session_id }
            | Op::AcpCancel { session_id } => {
                !stream.ring.lock().unwrap().shared_acp.contains(session_id)
            }
            Op::AcpDecide { .. }
            | Op::SshAuthReply { .. }
            | Op::ComputerDecide { .. }
            | Op::BrowserDecide { .. }
            | Op::MobilePairClaim { .. }
            | Op::MobileHubEnroll { .. } => true,
            _ => false,
        };
        if denied {
            stream.push(&Packet::error(&frame.id, "mobile operation not authorized"))?;
        } else if background_request(Origin::Hub, &frame.payload) {
            if jobs.len() >= 4 {
                stream.push(&Packet::error(&frame.id, "mobile busy"))?;
            } else {
                jobs.spawn(async move { node.request(Origin::Hub, frame).await });
            }
        } else {
            stream.push(&node.request(Origin::Hub, frame).await)?;
        }
    }
}
