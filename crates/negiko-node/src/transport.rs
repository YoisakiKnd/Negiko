use crate::{NodeHandle, Origin, Packet};
use anyhow::{Context, Result, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use negiko_protocol::{ControlFrame, ControlOp as Op};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpListener,
    time::{self, Instant},
};
use tokio_tungstenite::{
    WebSocketStream, accept_hdr_async,
    tungstenite::{
        Message,
        handshake::server::{Request, Response},
    },
};
use uuid::Uuid;

impl Packet {
    pub(crate) fn wire(self) -> Result<Message> {
        Ok(match self {
            Self::Control(frame) => Message::Text(serde_json::to_string(&frame)?.into()),
            Self::Binary(bytes) => Message::Binary(bytes.to_vec().into()),
        })
    }
}
impl NodeHandle {
    /// Native loopback clients only. Reject browser-origin requests and DNS
    /// rebinding hosts: the loopback endpoint carries local operator privileges.
    pub async fn serve(&self, listener: TcpListener) -> Result<()> {
        ensure!(
            listener.local_addr()?.ip().is_loopback(),
            "listen address must be loopback"
        );
        loop {
            let (socket, addr) = listener.accept().await?;
            if !addr.ip().is_loopback() {
                continue;
            }
            let node = self.clone();
            tokio::spawn(async move {
                let upgrade = accept_hdr_async(socket, |request: &Request, response: Response| {
                    let host = request
                        .headers()
                        .get("host")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|s| {
                            s.parse::<tokio_tungstenite::tungstenite::http::uri::Authority>()
                                .ok()
                        });
                    if request.uri().path() != "/ws"
                        || request.headers().contains_key("origin")
                        || !host.is_some_and(|h| {
                            matches!(h.host(), "127.0.0.1" | "[::1]" | "localhost")
                        })
                    {
                        return Err(tokio_tungstenite::tungstenite::http::Response::builder()
                            .status(403)
                            .body(None)
                            .expect("valid status"));
                    }
                    Ok(response)
                });
                if let Ok(Ok(ws)) = time::timeout(Duration::from_secs(10), upgrade).await {
                    let _ = node.pump(ws, None).await;
                }
            });
        }
    }
    pub(crate) async fn pump<S: AsyncRead + AsyncWrite + Unpin>(
        &self,
        mut ws: WebSocketStream<S>,
        hub: Option<(&str, Duration)>,
    ) -> Result<()> {
        let origin = if hub.is_some() {
            Origin::Hub
        } else {
            Origin::Local
        };
        self.authorize(origin)?;
        let mut events = match origin {
            Origin::Hub => self.0.bus.hub.as_ref().context("hub disabled")?.subscribe(),
            Origin::Local => self.subscribe(),
        };
        let period = hub.map_or(Duration::from_secs(60), |(_, p)| p);
        let mut heartbeat = time::interval_at(Instant::now() + period, period);
        heartbeat.set_missed_tick_behavior(time::MissedTickBehavior::Delay);
        let mut last_pong = Instant::now();
        loop {
            let packet = tokio::select! {
                _ = heartbeat.tick(), if hub.is_some() => {
                    ensure!(last_pong.elapsed() < period * 4, "hub heartbeat expired");
                    let timestamp_ms = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as i64;
                    Packet::control(&Uuid::new_v4().to_string(), Op::NodePing { timestamp_ms })
                }
                event = events.recv() => event.context("subscriber lagged; reconnect and request a snapshot")?,
                incoming = ws.next() => match incoming.context("socket ended")?? {
                    Message::Close(_) => return Ok(()),
                    Message::Ping(_) => { ws.flush().await?; continue; }
                    Message::Pong(_) | Message::Frame(_) => continue,
                    Message::Binary(bytes) => match self.input(origin, &bytes).await {
                        Ok(()) => continue,
                        Err(e) => Packet::error("", e),
                    },
                    Message::Text(text) => {
                        let Ok(frame) = serde_json::from_str::<ControlFrame>(&text) else {
                            send(&mut ws, Packet::error("", "invalid control frame")).await?;
                            continue;
                        };
                        if let Some((node_id, _)) = hub {
                            if frame.target_node_id.as_deref().is_some_and(|target| target != node_id) {
                                bail!("wrong target node");
                            }
                            if matches!(frame.payload, Op::NodePong { .. }) {
                                last_pong = Instant::now();
                                continue;
                            }
                        }
                        if let Op::PtySnapshotRequest { session_id } = frame.payload {
                            match self.0.ptys.snapshot(session_id, Some(&events)) {
                                Ok((snapshot, pending)) => {
                                    // Anything queued before the snapshot must go first,
                                    // never apply old bytes to a freshly restored screen.
                                    for _ in 0..pending { send(&mut ws, events.try_recv()?).await?; }
                                    snapshot
                                }
                                Err(e) => Packet::error(&frame.id, e),
                            }
                        } else {
                            self.request(origin, frame).await
                        }
                    }
                }
            };
            send(&mut ws, packet).await?;
        }
    }
}

async fn send<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    packet: Packet,
) -> Result<()> {
    time::timeout(Duration::from_secs(15), ws.send(packet.wire()?)).await??;
    Ok(())
}
