use crate::{NodeHandle, Origin, Packet};
use anyhow::{Context, Result, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use negiko_protocol::{ControlFrame, ControlOp as Op, SecurityMode};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::broadcast::{
    Receiver,
    error::{RecvError, TryRecvError},
};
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

/// Older clients expect only pty.closed for their own shell, and no PTY
/// frames at all for ACP tools. A v9 PTY request opts a socket into the pool.
#[derive(Default)]
struct PoolEvents {
    enabled: bool,
    agents: std::collections::HashSet<Uuid>,
}
impl PoolEvents {
    fn observe(&mut self, op: &Op) {
        if matches!(
            op,
            Op::PtyList
                | Op::AgentNativeCatalog
                | Op::AgentNativeSpawn { .. }
                | Op::AgentStateList
                | Op::AgentNativeDecide { .. }
                | Op::PtyBlockQuery { .. }
                | Op::PtyPaste { .. }
                | Op::PtySetMeta { .. }
                | Op::PtyOpen {
                    shell_integration: Some(_),
                    ..
                }
        ) {
            self.enabled = true;
            self.agents.clear();
        }
    }
    fn accepts(&mut self, packet: &Packet) -> bool {
        if self.enabled {
            return true;
        }
        match packet {
            Packet::Control(frame) => match &frame.payload {
                Op::PtySessionUpdated { session } => {
                    if session.kind != negiko_protocol::PtySessionKind::Shell {
                        self.agents.insert(session.session_id);
                    }
                    false
                }
                Op::PtyBlocks { .. } | Op::AgentStateEvent { .. } => false,
                Op::PtyClosed { session_id, .. } => !self.agents.remove(session_id),
                _ => true,
            },
            Packet::Binary(data) => {
                self.agents.is_empty()
                    || !negiko_protocol::BinaryFrame::decode(data)
                        .is_ok_and(|f| self.agents.contains(&f.session_id))
            }
        }
    }
}

impl Packet {
    pub(crate) fn wire(self) -> Result<Message> {
        Ok(match self {
            Self::Control(frame) => Message::Text(serde_json::to_string(&frame)?.into()),
            Self::Binary(bytes) => Message::Binary(bytes.to_vec().into()),
        })
    }
}
// Keep auth replies, cancellation and heartbeat on the socket task. Operations
// that wait on a process, a remote peer or an approval share its four job slots.
pub(super) fn background_request(origin: Origin, op: &Op) -> bool {
    (origin == Origin::Hub && matches!(op, Op::SftpTransferEnqueue { .. }))
        || matches!(
            op,
            Op::LocalExec { .. }
                | Op::AgentNativeCatalog
                | Op::LocalGitClone { .. }
                | Op::MobileDecide { .. }
                | Op::MobilePendingApprovals
                | Op::AiAssist { .. }
                | Op::MissionsPlanAi { .. }
                | Op::MissionsStart { .. }
                | Op::MissionsDelete { .. }
                | Op::MissionsTaskRetry { .. }
                | Op::MissionsTaskMerge { .. }
                | Op::SshDaemonProbe { .. }
                | Op::SshDaemonDeploy { .. }
                | Op::PreviewResolveElement { .. }
                | Op::TokenSavingsReset
                | Op::TokenPreviewCompress { .. }
                | Op::ComputerConfigGet
                | Op::ComputerConfigSet { .. }
                | Op::ComputerApprovalGrant { .. }
                | Op::ComputerApprovalRevoke { .. }
                | Op::ComputerOpenPrivacy { .. }
                | Op::ComputerCaptureWindowQuick { .. }
                | Op::ComputerActionLogQuery
                | Op::BrowserConfigGet
                | Op::BrowserConfigSet { .. }
                | Op::BrowserRelayToken
                | Op::BrowserRelayRotateToken
                | Op::BrowserRelayExport
                | Op::BrowserRelayLaunch
                | Op::LocalWebSearch { .. }
                | Op::LocalWebFetch { .. }
                | Op::SearchGlobal { .. }
                | Op::CronRunNow { .. }
                | Op::ChannelsTestSend { .. }
                | Op::ChannelsUpsert { .. }
                | Op::ChannelsDelete { .. }
                | Op::VoiceConfigGet
                | Op::VoiceConfigSet { .. }
                | Op::VoiceTranscribe { .. }
                | Op::VoiceRecordClip { .. }
                | Op::VoiceSynthesize { .. }
                | Op::ProbeCliAgent { .. }
                | Op::ProbeWebSearch { .. }
                | Op::ProbeActivePorts
                | Op::ProbeSshHost { .. }
                | Op::ComputerDoctor
                | Op::ComputerListApps
                | Op::ComputerLaunchApp { .. }
                | Op::ComputerSnapshot { .. }
                | Op::ComputerAct { .. }
                | Op::ComputerBatch { .. }
                | Op::ComputerScreenshot { .. }
                | Op::ComputerClose { .. }
                | Op::BotComputerToolCall { .. }
                | Op::ComputerDecide { .. }
                | Op::BrowserOpen { .. }
                | Op::BrowserSnapshot { .. }
                | Op::BrowserAct { .. }
                | Op::BrowserBatch { .. }
                | Op::BrowserScreenshot { .. }
                | Op::BrowserClose { .. }
                | Op::BotBrowserToolCall { .. }
                | Op::LocalWorkspaceGit { .. }
                | Op::LocalFsWrite { .. }
                | Op::SftpReadFile { .. }
                | Op::SftpWriteFile { .. }
                | Op::SftpListDir { .. }
                | Op::SftpRemove { .. }
                | Op::SftpRename { .. }
                | Op::SftpMkdir { .. }
                | Op::SftpDiff { .. }
                | Op::SftpScanScope { .. }
                | Op::SftpRemoveTree { .. }
                | Op::SshExec { .. }
                | Op::SshGitDiff { .. }
                | Op::SshGitStatus { .. }
                | Op::AcpSpawn {
                    ssh_host_id: Some(_),
                    ..
                }
                | Op::LocalMcpResourcesList { .. }
                | Op::LocalMcpResourceRead { .. }
                | Op::LocalMcpPromptsList { .. }
                | Op::LocalMcpPromptGet { .. }
                | Op::LocalMcpProbe { .. }
                | Op::LocalMcpToolsList { .. }
                | Op::LocalMcpToolCall { .. }
        )
}
impl NodeHandle {
    /// Native loopback clients only. Reject browser-origin requests and DNS
    /// rebinding hosts: the loopback endpoint carries local operator privileges.
    pub async fn serve(&self, listener: TcpListener) -> Result<()> {
        self.start_scheduler();
        self.start_channels(None);
        self.start_mobile()?;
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
                    let _ = node
                        .pump(ws, None, node.0.catalog_changed.subscribe())
                        .await;
                }
            });
        }
    }
    pub(crate) async fn pump<S: AsyncRead + AsyncWrite + Unpin>(
        &self,
        mut ws: WebSocketStream<S>,
        hub: Option<(&str, Duration, SecurityMode)>,
        mut catalog: tokio::sync::watch::Receiver<()>,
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
        // Policy can change between sending hello and receiving welcome.
        if let Some((_, _, announced)) = hub
            && announced != self.security_mode()
        {
            send(
                &mut ws,
                Packet::control(
                    "",
                    Op::NodePolicy {
                        security_mode: self.security_mode(),
                    },
                ),
            )
            .await?;
        }
        let period = hub.map_or(Duration::from_secs(60), |(_, p, _)| p);
        let mut heartbeat = time::interval_at(Instant::now() + period, period);
        heartbeat.set_missed_tick_behavior(time::MissedTickBehavior::Delay);
        let mut last_pong = Instant::now();
        let mut jobs = tokio::task::JoinSet::new();
        let mut pool_events = PoolEvents::default();
        let mut cancels =
            std::collections::HashMap::<String, tokio_util::sync::CancellationToken>::new();
        'socket: loop {
            let packet = tokio::select! {
                Some(result)=jobs.join_next(),if !jobs.is_empty()=>{
                    let (id, packet) = result?;
                    cancels.remove(&id);
                    packet
                }
                _ = heartbeat.tick(), if hub.is_some() => {
                    ensure!(last_pong.elapsed() < period * 4, "hub heartbeat expired");
                    let timestamp_ms = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as i64;
                    Packet::control(&Uuid::new_v4().to_string(), Op::NodePing { timestamp_ms })
                }
                update=catalog.changed(), if hub.is_some()=>{
                    update?;
                    let node_id=hub.context("missing hub identity")?.0;
                    Packet::control("",Op::NodePresence{nodes:vec![self.summary(node_id.into())]})
                },
                event = events.recv() => match event {
                    Ok(packet) if pool_events.accepts(&packet)=>packet,
                    Ok(_)=>continue,
                    Err(RecvError::Closed)=>return Ok(()),
                    Err(RecvError::Lagged(_))=>{
                        self.recover(&mut ws,origin,&mut events,&mut pool_events).await?;
                        continue;
                    }
                },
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
                        if let Some((node_id, _, _)) = hub {
                            if frame.target_node_id.as_deref().is_some_and(|target| target != node_id) {
                                bail!("wrong target node");
                            }
                            if matches!(frame.payload, Op::NodePong { .. }) {
                                last_pong = Instant::now();
                                continue;
                            }
                        }
                        pool_events.observe(&frame.payload);
                        // The same socket must remain responsive to Stop and heartbeat
                        // while the child or a high-risk approval is pending.
                        if let Op::LocalExecCancel { request_id } = frame.payload {
                            if let Some(stop) = cancels.get(&request_id) { stop.cancel(); }
                            Packet::control(&frame.id, Op::Ack)
                        } else if background_request(origin, &frame.payload) {
                            if jobs.len() >= 4 || cancels.contains_key(&frame.id) {
                                Packet::error(&frame.id, "workspace operation busy")
                            } else {
                                let node = self.clone();
                                let id = frame.id.clone();
                                let stop = tokio_util::sync::CancellationToken::new();
                                cancels.insert(id.clone(), stop.clone());
                                jobs.spawn(async move {
                                    let reply = tokio::select! {
                                        biased;
                                        _ = stop.cancelled() => Packet::error(&id, "Cancelled"),
                                        p = node.request(origin, frame) => p,
                                    };
                                    (id, reply)
                                });
                                continue;
                            }
                        } else if let Op::PtySnapshotRequest { session_id } = frame.payload {
                            match self.0.ptys.snapshot(session_id,origin, Some(&events)) {
                                Ok((snapshot, pending)) => {
                                    // Anything queued before the snapshot must go first,
                                    // never apply old bytes to a freshly restored screen.
                                    for _ in 0..pending {
                                        match events.try_recv() {
                                            Ok(event) if pool_events.accepts(&event)=>send(&mut ws,event).await?,
                                            Ok(_)=>{},
                                            Err(TryRecvError::Lagged(_))=>{
                                                self.recover(&mut ws,origin,&mut events,&mut pool_events).await?;
                                                continue 'socket;
                                            }
                                            Err(e)=>return Err(e.into()),
                                        }
                                    }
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
    async fn recover<S: AsyncRead + AsyncWrite + Unpin>(
        &self,
        ws: &mut WebSocketStream<S>,
        origin: Origin,
        events: &mut Receiver<Packet>,
        pool_events: &mut PoolEvents,
    ) -> Result<()> {
        for packet in self.0.ptys.recover(origin, events) {
            if pool_events.accepts(&packet) {
                send(ws, packet).await?;
            }
        }
        if origin == Origin::Hub {
            // The dropped prefix could have contained the last policy update.
            send(
                ws,
                Packet::control(
                    "",
                    Op::NodePolicy {
                        security_mode: self.security_mode(),
                    },
                ),
            )
            .await?;
        }
        Ok(())
    }
}

async fn send<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    packet: Packet,
) -> Result<()> {
    time::timeout(Duration::from_secs(15), ws.send(packet.wire()?)).await??;
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::{
        EVENT_CAPACITY,
        config::{Credentials, NodeConfig},
    };
    use negiko_protocol::{BinaryFrame, FrameKind};
    use negiko_term::ScreenSnapshot;

    fn frame(payload: Op) -> ControlFrame {
        ControlFrame {
            id: "probe".into(),
            target_node_id: None,
            payload,
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn lag_repaints_shared_ptys_without_disconnect_or_private_snapshots() {
        time::timeout(Duration::from_secs(10), async {
            let dir = tempfile::tempdir().unwrap();
            let node = NodeHandle::new(NodeConfig {
                security_mode: SecurityMode::FullTrust,
                allowed_roots: vec![dir.path().to_owned()],
                ..Default::default()
            })
            .unwrap();
            let mut watch = node.subscribe();
            let mut shared = Vec::new();
            for origin in [Origin::Local, Origin::Hub, Origin::Hub] {
                let open = Op::PtyOpen {
                    cwd: dir.path().to_string_lossy().into_owned(),
                    rows: 10,
                    cols: 40,
                    program: Some("/bin/sh".into()),
                    args: vec!["-c".into(), "printf live; exec /bin/cat".into()],
                    ssh_host_id: None,
                    shell_integration: None,
                    env: Default::default(),
                };
                let Packet::Control(reply) = node.request(origin, frame(open)).await else {
                    panic!()
                };
                let Op::PtyOpened { session_id } = reply.payload else {
                    panic!("{:?}", reply.payload)
                };
                if origin == Origin::Hub {
                    shared.push(session_id);
                }
                let mut output = Vec::new();
                while output.len() < 4 {
                    let Packet::Binary(data) = watch.recv().await.unwrap() else {
                        panic!()
                    };
                    let frame = BinaryFrame::decode(&data).unwrap();
                    assert_eq!(frame.session_id, session_id);
                    output.extend_from_slice(frame.payload);
                }
                assert_eq!(output, b"live");
            }
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let creds = Credentials {
                node_id: "n".into(),
                device_token: "key".into(),
                bridge_ws_url: format!("ws://{}/bridge", listener.local_addr().unwrap()),
            };
            let client = node.clone();
            let task = tokio::spawn(async move { client.connect_hub(creds).await });
            let mut socket = tokio_tungstenite::accept_async(listener.accept().await.unwrap().0)
                .await
                .unwrap();
            assert!(matches!(socket.next().await, Some(Ok(Message::Text(_)))));
            send(
                &mut socket,
                Packet::control(
                    "hello",
                    Op::NodeWelcome {
                        node_id: "n".into(),
                        version: 1,
                        heartbeat_ms: 30000,
                    },
                ),
            )
            .await
            .unwrap();
            send(
                &mut socket,
                Packet::control("ping", Op::NodePing { timestamp_ms: 1 }),
            )
            .await
            .unwrap();
            assert_eq!(
                socket.next().await.unwrap().unwrap(),
                Packet::control("ping", Op::NodePong { timestamp_ms: 1 })
                    .wire()
                    .unwrap()
            );
            // The single-thread executor cannot poll the bridge during this burst.
            // Saturate the real broadcast ring without relying on TCP buffer sizes.
            assert_eq!(EVENT_CAPACITY, 4096);
            for _ in 0..=EVENT_CAPACITY {
                node.0
                    .bus
                    .send(Packet::binary(FrameKind::PtyStdout, shared[0], b"stale"));
            }
            node.0.bus.emit("survivor", Op::Ack);
            assert_eq!(
                socket.next().await.unwrap().unwrap(),
                Packet::control("survivor", Op::Ack).wire().unwrap()
            );
            for _ in 0..2 {
                let Message::Binary(bytes) = socket.next().await.unwrap().unwrap() else {
                    panic!("missing repaint")
                };
                let binary = BinaryFrame::decode(&bytes).unwrap();
                assert_eq!(binary.kind, FrameKind::ScreenSnapshot);
                assert!(shared.contains(&binary.session_id));
                shared.retain(|id| *id != binary.session_id);
                assert_eq!(
                    ScreenSnapshot::decode(binary.payload).unwrap().contents(),
                    "live"
                );
            }
            assert_eq!(
                socket.next().await.unwrap().unwrap(),
                Packet::control(
                    "",
                    Op::NodePolicy {
                        security_mode: SecurityMode::FullTrust
                    }
                )
                .wire()
                .unwrap()
            );
            send(
                &mut socket,
                Packet::control("still-open", Op::NodePing { timestamp_ms: 2 }),
            )
            .await
            .unwrap();
            assert_eq!(
                socket.next().await.unwrap().unwrap(),
                Packet::control("still-open", Op::NodePong { timestamp_ms: 2 })
                    .wire()
                    .unwrap()
            );
            task.abort();
            let _ = task.await;
        })
        .await
        .unwrap();
    }
}
