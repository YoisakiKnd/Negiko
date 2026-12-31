//! One authenticated MV3 worker per listener. Logical session IDs, not Chrome
//! tab IDs, are capabilities. An old CDP handle never follows a new connection.
use crate::{
    cdp::{Cdp, Reply},
    extension, gate, network,
};
use anyhow::{Context, Result, ensure};
use futures_util::{SinkExt, StreamExt};
use negiko_protocol::BrowserRelayStatus;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{mpsc, oneshot},
    task::{JoinHandle, JoinSet},
    time::timeout,
};
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async_with_config,
    tungstenite::{
        Message,
        handshake::server::{Request, Response},
        protocol::WebSocketConfig,
    },
};

struct Route {
    challenge: Arc<OnceLock<String>>,
    ports: Vec<u16>,
}
struct Peer {
    tx: mpsc::Sender<(Value, Reply)>,
    _disconnect: oneshot::Sender<()>,
    browser: Option<String>,
    version: Option<String>,
    routes: HashMap<String, Route>,
}
struct State {
    token: String,
    peer: Option<Peer>,
    next: u64,
}
type Shared = Arc<Mutex<State>>;

pub struct BrowserRelay {
    state: Shared,
    listener: JoinHandle<()>,
    dir: PathBuf,
    port: u16,
}
impl Drop for BrowserRelay {
    fn drop(&mut self) {
        self.listener.abort();
    }
}
fn check_secret(token: &str) -> Result<()> {
    ensure!(
        token.len() >= 32 && token.len() <= 128 && token.bytes().all(|b| b.is_ascii_hexdigit()),
        "expected a random hex relay token"
    );
    Ok(())
}
impl BrowserRelay {
    pub async fn bind(dir: PathBuf, port: u16, token: String) -> Result<Self> {
        check_secret(&token)?;
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
        let port = listener.local_addr()?.port();
        let state = Arc::new(Mutex::new(State {
            token,
            peer: None,
            next: 0,
        }));
        let shared = state.clone();
        let listener = tokio::spawn(async move {
            let mut workers = JoinSet::new();
            loop {
                tokio::select! {
                    Some(_)=workers.join_next(),if !workers.is_empty()=>(),
                    accepted=listener.accept()=>{
                        let Ok((socket,_))=accepted else{break};
                        if workers.len()<16 { workers.spawn(serve(socket,shared.clone())); }
                    }
                }
            }
        });
        Ok(Self {
            listener,
            dir,
            port,
            state,
        })
    }
    pub fn status(&self) -> BrowserRelayStatus {
        let state = self.state.lock().unwrap();
        let peer = state.peer.as_ref();
        BrowserRelayStatus {
            connected: peer.is_some(),
            browser_name: peer.and_then(|p| p.browser.clone()),
            extension_version: peer.and_then(|p| p.version.clone()),
            extension_dir: self.dir.to_string_lossy().into_owned(),
            relay_port: self.port,
            attached_tabs: peer.map_or(0, |p| p.routes.len() as u32),
            auth_token_preview: format!("{}…", &state.token[..6]),
        }
    }
    pub fn token(&self) -> String {
        self.state.lock().unwrap().token.clone()
    }
    pub fn export(&self) -> Result<()> {
        extension::export(&self.dir, self.port, &self.state.lock().unwrap().token)
    }
    pub fn rotate(&self, token: String) -> Result<()> {
        check_secret(&token)?;
        let mut state = self.state.lock().unwrap();
        extension::export(&self.dir, self.port, &token)?;
        state.token = token;
        state.peer = None; // dropping the sender cancels even a blocked socket write
        Ok(())
    }
    pub fn launch(&self, path: Option<PathBuf>) -> Result<()> {
        self.export()?;
        extension::launch(&self.dir, path)
    }
    pub(crate) async fn open(&self, ports: &[u16]) -> Result<Cdp> {
        let cdp = {
            let mut state = self.state.lock().unwrap();
            state.next += 1;
            let id = state.next.to_string();
            let peer = state
                .peer
                .as_mut()
                .context("Negiko Browser extension not connected")?;
            ensure!(peer.routes.len() < 16, "relay tab limit reached");
            let challenge = Arc::new(OnceLock::new());
            peer.routes.insert(
                id.clone(),
                Route {
                    challenge: challenge.clone(),
                    ports: ports.to_owned(),
                },
            );
            Cdp::relayed(peer.tx.clone(), id, challenge)
        };
        cdp.call("Negiko.open", json!({})).await?;
        Ok(cdp)
    }
}

// Token length is public. Accumulate all differences without a data-dependent
// exit. Keep LLVM from replacing the comparison with a short-circuit memcmp.
fn matches_secret(expected: &str, supplied: &str) -> bool {
    if expected.len() != supplied.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in expected.bytes().zip(supplied.bytes()) {
        diff = std::hint::black_box(diff | (a ^ b));
    }
    diff == 0
}
fn authorized(req: &Request, token: &str) -> bool {
    let host = req
        .headers()
        .get("host")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| {
            s.parse::<tokio_tungstenite::tungstenite::http::uri::Authority>()
                .ok()
        });
    if req.uri().path() != "/ws/browser-relay"
        || !host.is_some_and(|h| matches!(h.host(), "127.0.0.1" | "localhost"))
    {
        return false;
    }
    let mut origins = req.headers().get_all("origin").iter();
    if let Some(origin) = origins.next() {
        let Ok(s) = origin.to_str() else { return false };
        if origins.next().is_some()
            || !(s.is_empty()
                || s.strip_prefix("chrome-extension://")
                    .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_lowercase())))
        {
            return false;
        }
    }
    let mut tokens = req
        .uri()
        .query()
        .unwrap_or_default()
        .split('&')
        .filter_map(|s| s.strip_prefix("token="));
    tokens.next().is_some_and(|t| matches_secret(token, t)) && tokens.next().is_none()
}
async fn serve(socket: TcpStream, shared: Shared) -> Result<()> {
    let secret = shared.lock().unwrap().token.clone();
    #[allow(clippy::result_large_err)]
    let auth = |req: &Request, res: Response| {
        if authorized(req, &secret) {
            Ok(res)
        } else {
            Err(Response::builder().status(403).body(None).unwrap())
        }
    };
    let config = WebSocketConfig::default()
        .max_frame_size(Some(16 << 20))
        .max_message_size(Some(16 << 20));
    let ws = timeout(
        Duration::from_secs(4),
        accept_hdr_async_with_config(socket, auth, Some(config)),
    )
    .await??;
    let (tx, rx) = mpsc::channel(64);
    let (disconnect, stop) = oneshot::channel();
    {
        let mut state = shared.lock().unwrap();
        ensure!(
            state.token == secret && state.peer.is_none(),
            "relay busy or stale"
        );
        state.peer = Some(Peer {
            tx: tx.clone(),
            _disconnect: disconnect,
            browser: None,
            version: None,
            routes: HashMap::new(),
        });
    }
    let result = tokio::select! {biased;_=stop=>Ok(()),r=pump(ws,rx,&shared,&tx)=>r};
    let mut state = shared.lock().unwrap();
    if state.peer.as_ref().is_some_and(|p| p.tx.same_channel(&tx)) {
        state.peer = None;
    }
    result
}
async fn pump(
    mut ws: WebSocketStream<TcpStream>,
    mut rx: mpsc::Receiver<(Value, Reply)>,
    shared: &Shared,
    tx: &mpsc::Sender<(Value, Reply)>,
) -> Result<()> {
    let mut pending = HashMap::<u64, Reply>::new();
    let mut checks = JoinSet::<Value>::new();
    let mut next = 0u64;
    loop {
        next += 1;
        let mut out = tokio::select! {
            item = rx.recv() => {
                let Some((req, reply)) = item else { break };
                let mut state = shared.lock().unwrap();
                let peer = state.peer.as_mut().filter(|p| p.tx.same_channel(tx)).context("disconnected")?;
                let id = req["sessionId"].as_str().context("no session")?;
                if !peer.routes.contains_key(id) { continue; }
                // A session's Drop path has no waiter but still needs to close its tab.
                if req["method"] == "Negiko.close" {
                    peer.routes.remove(id);
                } else if reply.is_closed() {
                    continue;
                }
                pending.retain(|_, p| !p.is_closed());
                ensure!(pending.len() < 64, "too many pending commands");
                pending.insert(next, reply);
                req
            }
            Some(result) = checks.join_next(), if !checks.is_empty() => result?,
            frame = ws.next() => {
                let Some(frame) = frame else { break };
                let frame = frame?;
                if frame.is_close() { break; }
                let Message::Text(line) = frame else { continue };
                let msg: Value = serde_json::from_str(&line)?;
                if let Some(id) = msg["id"].as_u64() {
                    if let Some(reply) = pending.remove(&id) { let _ = reply.send(msg); }
                    continue;
                }
                let mut state = shared.lock().unwrap();
                let peer = state.peer.as_mut().filter(|p| p.tx.same_channel(tx)).context("disconnected")?;
                let Some(message) = event(peer, &msg, &mut checks)? else { continue };
                message
            }
        };
        out["id"] = next.into();
        ws.send(Message::Text(out.to_string().into())).await?;
    }
    Ok(())
}
fn event(peer: &mut Peer, msg: &Value, checks: &mut JoinSet<Value>) -> Result<Option<Value>> {
    let params = &msg["params"];
    let method = msg["method"].as_str().unwrap_or_default();
    let session = msg["sessionId"].as_str().unwrap_or_default();
    match method {
        "Negiko.ping" => return Ok(Some(json!({"method":"Negiko.pong"}))),
        "Negiko.hello" => {
            let text = |key: &str| params[key].as_str().map(|s| s.chars().take(64).collect());
            peer.browser = text("browser_name");
            peer.version = text("extension_version");
        }
        "Negiko.detached" => {
            peer.routes.remove(session);
        }
        _ => {
            let Some(route) = peer.routes.get(session) else {
                return Ok(None);
            };
            let url = params["frame"]["url"]
                .as_str()
                .or_else(|| params["url"].as_str())
                .unwrap_or_default();
            if method == "Fetch.requestPaused" {
                ensure!(checks.len() < 128, "too many paused requests");
                let ports = route.ports.clone();
                let url = url.to_owned();
                let session = session.to_owned();
                let request = params["requestId"].clone();
                checks.spawn(async move {
                    if network::validate_url_with_ports(&url, false, &ports).await.is_ok() {
                        json!({"sessionId":session,"method":"Fetch.continueRequest","params":{"requestId":request}})
                    } else {
                        json!({"sessionId":session,"method":"Fetch.failRequest","params":{"requestId":request,"errorReason":"BlockedByClient"}})
                    }
                });
            } else if gate::challenge(url)
                || params["message"].as_str().is_some_and(gate::challenge)
            {
                let _ = route.challenge.set(url.chars().take(1024).collect());
            }
        }
    }
    Ok(None)
}
