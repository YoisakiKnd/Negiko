//! All route mutations and sends are serialized. Never await a socket while
//! holding the registry: slow clients are disconnected rather than losing bytes.
use crate::error::Result;
use axum::extract::ws::Message;
use negiko_protocol::{
    BinaryFrame, ControlFrame,
    ControlOp::{self, *},
    FrameKind, NodeSummary,
};
use sqlx::SqlitePool;
use std::collections::HashMap;
use std::collections::VecDeque;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Clone)]
pub struct Peer {
    pub id: Uuid,
    pub uid: String,
    pub stop: CancellationToken,
    pub tx: mpsc::Sender<Message>,
}

pub fn frame(id: &str, payload: ControlOp) -> Message {
    let frame = ControlFrame {
        id: id.into(),
        target_node_id: None,
        payload,
    };
    Message::Text(
        serde_json::to_string(&frame)
            .expect("typed control frame")
            .into(),
    )
}

impl Peer {
    pub fn send(&self, message: Message) {
        if self.tx.try_send(message).is_err() {
            self.stop.cancel();
        }
    }

    pub fn error(&self, id: &str, code: &str) {
        self.send(frame(
            id,
            Error {
                code: code.into(),
                message: code.replace('_', " "),
            },
        ));
    }
}

struct Node {
    peer: Peer,
    summary: NodeSummary,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Acp,
    Pty,
    Recipe,
}
struct Route {
    owner: String,
    node: String,
    kind: Kind,
}

#[derive(Default)]
struct Replay {
    seq: u64,
    bytes: usize,
    frames: VecDeque<Recorded>,
}
struct Recorded {
    seq: u64,
    node: String,
    data: axum::extract::ws::Utf8Bytes,
    at: std::time::Instant,
}
impl Replay {
    fn prune(&mut self) {
        while self.frames.len() > 256
            || self.bytes > 4 * 1024 * 1024
            || self
                .frames
                .front()
                .is_some_and(|f| f.at.elapsed().as_secs() >= 120)
        {
            self.bytes -= self.frames.pop_front().unwrap().data.len();
        }
    }
    fn push(&mut self, node: &str, f: &ControlFrame) -> Message {
        self.seq += 1;
        let mut value = serde_json::to_value(f).expect("typed frame");
        value["seq"] = self.seq.into();
        let data: axum::extract::ws::Utf8Bytes = value.to_string().into();
        self.bytes += data.len();
        self.frames.push_back(Recorded {
            seq: self.seq,
            node: node.into(),
            data: data.clone(),
            at: std::time::Instant::now(),
        });
        self.prune();
        Message::Text(data)
    }
}

#[derive(Default)]
pub struct Relay {
    // Pair claims return bearer credentials. Never broadcast or replay these
    // responses (or pending prompt details), even to another tab of the owner.
    mobile: HashMap<String, MobileRoute>,
    replay: HashMap<String, Replay>,
    clients: HashMap<Uuid, (Peer, String)>,
    nodes: HashMap<String, Node>,
    // Embedded nodes share a public ID but never a routing key or channel.
    clouds: HashMap<String, Node>,
    routes: HashMap<Uuid, Route>,
}

struct MobileRoute {
    client: Uuid,
    node: Uuid,
    original_id: String,
    started: std::time::Instant,
}

impl Relay {
    pub fn has_cloud(&self, uid: &str) -> bool {
        self.clouds.contains_key(uid)
    }
    pub fn attach_cloud(&mut self, peer: Peer, summary: NodeSummary) {
        self.clouds.insert(peer.uid.clone(), Node { peer, summary });
    }
    fn endpoint(&self, uid: &str, nid: &str) -> Option<&Node> {
        if nid == crate::cloud::ID {
            self.clouds.get(uid)
        } else {
            self.nodes.get(nid)
        }
    }
    pub fn attach_client(&mut self, peer: Peer, hash: String, resume: Option<u64>) {
        // Called under the relay lock after re-authentication. There is no gap
        // between the replay watermark and registration for live delivery.
        if let Some(after) = resume
            && let Some(ring) = self.replay.get_mut(&peer.uid)
        {
            ring.prune();
            if after > ring.seq
                || (after < ring.seq && ring.frames.front().is_none_or(|f| f.seq > after + 1))
            {
                peer.error("", "resume_gap");
            }
            for f in &ring.frames {
                if f.seq > after {
                    peer.send(Message::Text(f.data.clone()))
                }
            }
        } else if resume.is_some_and(|after| after != 0) {
            // A restart loses the in-memory watermark. Request a fresh snapshot.
            peer.error("", "resume_gap");
        }
        self.clients.insert(peer.id, (peer, hash));
    }

    pub fn remove_client(&mut self, id: Uuid) {
        self.mobile.retain(|_, route| route.client != id);
        self.clients.remove(&id);
    }

    pub fn revoke(&self, hash: &str) {
        for (peer, session) in self.clients.values() {
            if session == hash {
                peer.stop.cancel();
            }
        }
    }

    fn broadcast(&self, uid: &str, message: Message) {
        for (peer, _) in self.clients.values() {
            if peer.uid == uid {
                peer.send(message.clone());
            }
        }
    }

    pub fn attach(&mut self, peer: Peer, summary: NodeSummary) {
        if let Some(old) = self
            .nodes
            .insert(summary.node_id.clone(), Node { peer, summary })
        {
            old.peer.stop.cancel();
        }
    }

    pub fn current(&self, nid: &str, peer: &Peer) -> bool {
        self.nodes.get(nid).is_some_and(|n| n.peer.id == peer.id)
    }

    pub fn is_online(&self, nid: &str) -> bool {
        self.nodes.contains_key(nid)
    }

    pub fn online_count(&self, uid: &str) -> usize {
        self.nodes.values().filter(|n| n.peer.uid == uid).count()
    }
    // Keep session bindings across transient reconnects. Only the same
    // authenticated node can resume them (e.g. to serve a PTY snapshot).
    pub fn disconnect(&mut self, nid: &str) {
        if let Some(n) = self.nodes.remove(nid) {
            n.peer.stop.cancel();
        }
    }

    pub fn detach(&mut self, nid: &str) {
        for ring in self.replay.values_mut() {
            ring.frames.retain(|f| f.node != nid);
            ring.bytes = ring.frames.iter().map(|f| f.data.len()).sum();
        }
        self.disconnect(nid);
        self.routes.retain(|_, r| r.node != nid);
    }

    pub async fn summaries(&self, db: &SqlitePool, uid: &str) -> Result<Vec<NodeSummary>> {
        let rows = sqlx::query_as::<_, (String, String, String)>(
            "SELECT node_id, display_name, coalesce(os_info,'')
             FROM paired_nodes
             WHERE owner_user_id=?
             ORDER BY node_id",
        )
        .bind(uid)
        .fetch_all(db)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(node_id, display_name, os_info)| {
                if let Some(node) = self.nodes.get(&node_id) {
                    return node.summary.clone();
                }
                NodeSummary {
                    is_cloud_workspace: false,
                    node_id,
                    display_name,
                    os_info,
                    online: false,
                    security_mode: Default::default(),
                    agents: vec![],
                    recipes: vec![],
                    allowed_roots: vec![],
                }
            })
            .chain(self.clouds.get(uid).map(|node| node.summary.clone()))
            .collect())
    }

    pub async fn presence(&self, db: &SqlitePool, uid: &str) -> Result<()> {
        let nodes = self.summaries(db, uid).await?;
        self.broadcast(uid, frame("", NodePresence { nodes }));
        Ok(())
    }

    fn owns(&self, session: &Uuid, uid: &str, nid: &str, kind: Kind) -> bool {
        self.routes
            .get(session)
            .is_some_and(|r| r.owner == uid && r.node == nid && r.kind == kind)
    }

    pub async fn route_web(
        &mut self,
        db: &SqlitePool,
        peer: &Peer,
        f: &ControlFrame,
    ) -> Result<()> {
        if peer.stop.is_cancelled() {
            return Ok(());
        }
        // Check the authenticated endpoint first, even for unsupported ops.
        if let Some(nid) = &f.target_node_id {
            match self.endpoint(&peer.uid, nid) {
                Some(node) if node.peer.uid != peer.uid => {
                    peer.error(&f.id, "forbidden_node");
                    return Ok(());
                }
                None => {
                    let owned = sqlx::query(
                        "SELECT 1 FROM paired_nodes WHERE node_id=? AND owner_user_id=?",
                    )
                    .bind(nid)
                    .bind(&peer.uid)
                    .fetch_optional(db)
                    .await?
                    .is_some();
                    peer.error(
                        &f.id,
                        if owned {
                            "node_offline"
                        } else {
                            "forbidden_node"
                        },
                    );
                    return Ok(());
                }
                _ => {}
            }
        }
        self.forward(peer, f);
        Ok(())
    }

    fn forward(&mut self, peer: &Peer, f: &ControlFrame) {
        let id = &f.id;
        let target = f.target_node_id.as_deref();
        let session = match &f.payload {
            AcpDecide { session_id, .. }
            | AcpPrompt { session_id, .. }
            | AcpSetMode { session_id, .. }
            | AcpSetConfig { session_id, .. }
            | AcpSetModel { session_id, .. }
            | AcpSetThinking { session_id, .. }
            | AcpCompact { session_id, .. }
            | AcpClose { session_id }
            | AcpCancel { session_id } => Some((session_id, Kind::Acp)),
            PtyResize { session_id, .. }
            | PtySetMeta { session_id, .. }
            | PtyBlockQuery { session_id, .. }
            | PtyPaste { session_id, .. }
            | PtyClose { session_id }
            | PtySnapshotRequest { session_id }
            | PtyForegroundQuery { session_id } => Some((session_id, Kind::Pty)),
            NodePing { .. }
            | MobileStatus
            | MobilePairClaim { .. }
            | MobileHubEnroll { .. }
            | MobilePendingApprovals
            | MobileDecide { .. }
            | ComputerDoctor
            | ComputerListApps
            | ComputerLaunchApp { .. }
            | ComputerSnapshot { .. }
            | ComputerAct { .. }
            | ComputerBatch { .. }
            | ComputerScreenshot { .. }
            | ComputerClose { .. }
            | BotComputerToolCall { .. }
            | BrowserOpen { .. }
            | BrowserSnapshot { .. }
            | BrowserAct { .. }
            | BrowserBatch { .. }
            | BrowserScreenshot { .. }
            | BrowserClose { .. }
            | BotBrowserToolCall { .. }
            | RoomsList
            | RoomsUpsert { .. }
            | RoomsDelete { .. }
            | AiAssist { .. }
            | TokenSavingsQuery
            | SessionTokenSavingsQuery { .. }
            | AcpSpawn { .. }
            | SubagentSpawn { .. }
            | PtyOpen { .. }
            | PtyList
            | AgentNativeCatalog
            | AgentNativeSpawn { .. }
            | AgentStateList
            | SshHostList
            | SshHostUpsert { .. }
            | SshHostRemove { .. }
            | SshAuthReply { .. }
            | SftpScanScope { .. }
            | SftpRemoveTree { .. }
            | SftpTransferEnqueue { .. }
            | SftpTransferCancel { .. }
            | SftpQueueQuery
            | SftpListDir { .. }
            | SftpReadFile { .. }
            | SftpWriteFile { .. }
            | SftpMkdir { .. }
            | SftpRename { .. }
            | SftpRemove { .. }
            | SftpDiff { .. }
            | SshGitStatus { .. }
            | SshGitDiff { .. }
            | SshExec { .. }
            | MonitorQuery { .. }
            | LocalConfigGet
            | LocalAgentUpsert { .. }
            | LocalAgentRemove { .. }
            | LocalRecipeUpsert { .. }
            | LocalRecipeRemove { .. }
            | LocalMcpUpsert { .. }
            | LocalMcpRemove { .. }
            | LocalMcpToolsList { .. }
            | LocalMcpToolCall { .. }
            | LocalMcpResourcesList { .. }
            | LocalMcpResourceRead { .. }
            | LocalMcpPromptsList { .. }
            | LocalMcpPromptGet { .. }
            | LocalMcpProbe { .. }
            | LocalWorkspaceRules { .. }
            | LocalWebFetch { .. }
            | LocalWebSearch { .. }
            | LocalOpenApp { .. }
            | LocalMkdir { .. }
            | LocalWorkspaceTree { .. }
            | LocalWorkspaceRead { .. }
            | LocalWorkspaceGit { .. }
            | LocalFsDiff { .. }
            | LocalFsWrite { .. }
            | LocalFsSave { .. }
            | LocalFsRename { .. }
            | LocalFsDelete { .. }
            | LocalExec { .. }
            | LocalExecCancel { .. }
            | LocalFsTree { .. }
            | LocalFsRead { .. }
            | LocalGitStatus { .. }
            | LocalGitDiff { .. }
            | LocalGitInit { .. }
            | LocalGitClone { .. }
            | LocalGitDiscard { .. }
            | LocalGitSync { .. }
            | LocalGitLog { .. }
            | LocalGitStash { .. }
            | LocalGitStage { .. }
            | LocalGitCommit { .. }
            | LocalGitBranches { .. }
            | LocalGitCheckout { .. }
            | LocalWorktreeCreate { .. }
            | LocalWorktreeMerge { .. }
            | LocalWorktreeRemove { .. }
            | LocalRunRecipe { .. } => None,
            _ => return peer.error(id, "unsupported_op"),
        };
        let nid = if let Some((sid, kind)) = session {
            let Some(route) = self.routes.get(sid).filter(|r| {
                r.owner == peer.uid && r.kind == kind && target.is_none_or(|n| n == r.node)
            }) else {
                return peer.error(id, "forbidden_session");
            };
            &route.node
        } else if let Some(nid) = target {
            nid
        } else {
            return peer.error(id, "missing_node");
        };
        if let Some(node) = self
            .endpoint(&peer.uid, nid)
            .filter(|n| n.peer.uid == peer.uid)
            .map(|n| n.peer.clone())
        {
            let mut private;
            let f = if matches!(
                f.payload,
                MobileStatus
                    | MobilePairClaim { .. }
                    | MobileHubEnroll { .. }
                    | MobilePendingApprovals
                    | MobileDecide { .. }
            ) {
                self.mobile
                    .retain(|_, route| route.started.elapsed().as_secs() < 120);
                if self.mobile.len() >= 4096 {
                    return peer.error(id, "mobile_busy");
                }
                private = f.clone();
                private.id = Uuid::new_v4().to_string();
                self.mobile.insert(
                    private.id.clone(),
                    MobileRoute {
                        client: peer.id,
                        node: node.id,
                        original_id: id.clone(),
                        started: std::time::Instant::now(),
                    },
                );
                &private
            } else {
                f
            };
            let message = Message::Text(
                serde_json::to_string(f)
                    .expect("typed control frame")
                    .into(),
            );
            if nid == crate::cloud::ID {
                if node.tx.try_send(message).is_err() {
                    self.mobile.remove(&f.id);
                    peer.error(id, "workspace_busy");
                }
            } else {
                node.send(message);
            }
        } else {
            peer.error(id, "node_offline");
        }
    }

    pub fn stdin(&self, peer: &Peer, bytes: axum::body::Bytes) {
        if let Ok(binary) = BinaryFrame::decode(&bytes)
            && binary.kind == FrameKind::PtyStdin
            && let Some(route) = self
                .routes
                .get(&binary.session_id)
                .filter(|r| r.owner == peer.uid && r.kind == Kind::Pty)
            && let Some(node) = self
                .endpoint(&peer.uid, &route.node)
                .filter(|n| n.peer.uid == peer.uid)
        {
            if route.node == crate::cloud::ID {
                if node.peer.tx.try_send(Message::Binary(bytes)).is_err() {
                    peer.error("", "workspace_busy");
                }
                return;
            }
            return node.peer.send(Message::Binary(bytes));
        }
        peer.error("", "forbidden_session");
    }

    pub fn stdout(&self, peer: &Peer, nid: &str, bytes: axum::body::Bytes) {
        if let Ok(binary) = BinaryFrame::decode(&bytes)
            && matches!(
                binary.kind,
                FrameKind::PtyStdout | FrameKind::ScreenSnapshot
            )
            && self.owns(&binary.session_id, &peer.uid, nid, Kind::Pty)
        {
            self.broadcast(&peer.uid, Message::Binary(bytes));
        }
    }
    // Returns true when the caller must publish a fresh presence snapshot.
    pub fn route_node(&mut self, peer: &Peer, nid: &str, mut f: ControlFrame) -> bool {
        let uid = &peer.uid;
        if f.target_node_id.as_deref().is_some_and(|n| n != nid) {
            return false;
        }
        if matches!(
            f.payload,
            MobileState { .. }
                | MobilePairClaimed { .. }
                | MobileApprovalsState { .. }
                | Error { .. }
                | Ack
        ) && self.mobile.get(&f.id).is_some_and(|r| r.node == peer.id)
        {
            let route = self.mobile.remove(&f.id).unwrap();
            if let Some((client, _)) = self.clients.get(&route.client) {
                f.id = route.original_id;
                f.target_node_id = Some(nid.to_owned());
                client.send(Message::Text(
                    serde_json::to_string(&f).expect("typed frame").into(),
                ));
            }
            return false;
        }
        let mut opened = vec![];
        match &f.payload {
            // Only accept the live catalog for this authenticated socket. Never
            // accept identity, policy or another node's presence from this list.
            NodePresence { nodes } if nodes.len() == 1 && nodes[0].node_id == nid => {
                if let Some(node) = self.nodes.get_mut(nid) {
                    node.summary.agents.clone_from(&nodes[0].agents);
                    node.summary.recipes.clone_from(&nodes[0].recipes);
                }
                return true;
            }
            NodePolicy { security_mode } => {
                if let Some(node) = self.nodes.get_mut(nid) {
                    node.summary.security_mode = *security_mode;
                }
                return true;
            }
            NodePing { timestamp_ms } => {
                peer.send(frame(
                    &f.id,
                    NodePong {
                        timestamp_ms: *timestamp_ms,
                    },
                ));
                return false;
            }
            AcpSpawned { session_id, .. } => opened.push((*session_id, Kind::Acp)),
            SubagentSpawned {
                child_session_id, ..
            } => opened.push((*child_session_id, Kind::Acp)),
            PtyOpened { session_id } => opened.push((*session_id, Kind::Pty)),
            AgentNativeSpawned { pty_session_id, .. } => opened.push((*pty_session_id, Kind::Pty)),
            LocalRecipeStarted {
                run_id,
                pty_session_id,
            } => {
                opened.push((*run_id, Kind::Recipe));
                if let Some(sid) = pty_session_id {
                    opened.push((*sid, Kind::Pty));
                }
            }
            AcpEvent { session_id, .. } if self.owns(session_id, uid, nid, Kind::Acp) => {}
            AcpClosed { session_id, .. } if self.owns(session_id, uid, nid, Kind::Acp) => {
                self.routes.remove(session_id);
            }
            PtyClosed { session_id, .. } if self.owns(session_id, uid, nid, Kind::Pty) => {
                self.routes.remove(session_id);
            }
            LocalRecipeFinished { run_id, .. } if self.owns(run_id, uid, nid, Kind::Recipe) => {
                self.routes.remove(run_id);
            }
            Ack
            | ComputerOutput { .. }
            | BrowserSessionOutput { .. }
            | Error { .. }
            | NodePong { .. }
            | TokenSavingsState { .. }
            | RoomsEntries { .. }
            | AiAssistResult { .. }
            | PtyForegroundState { .. }
            | PtyEntries { .. }
            | PtySessionUpdated { .. }
            | PtyBlocks { .. }
            | PtyBlockOutput { .. }
            | AgentNativeCatalogState { .. }
            | AgentStateEvent { .. }
            | AgentStates { .. }
            | SshHostEntries { .. }
            | SshAuthPrompt { .. }
            | SftpScopePreview { .. }
            | SftpTransferQueued { .. }
            | SftpTransferUpdated { .. }
            | SftpQueueState { .. }
            | SftpEntries { .. }
            | MonitorSnapshot(..)
            | LocalConfigState { .. }
            | LocalMcpTools { .. }
            | LocalMcpToolResult { .. }
            | LocalMcpResources { .. }
            | LocalMcpResource { .. }
            | LocalMcpPrompts { .. }
            | LocalMcpPrompt { .. }
            | LocalWorkspaceRulesLoaded { .. }
            | LocalWebFetched { .. }
            | LocalWebSearchResults { .. }
            | LocalFsDiffPreview { .. }
            | LocalFsSaved { .. }
            | LocalExecOutput { .. }
            | LocalFsEntries { .. }
            | LocalFsContent { .. }
            | LocalGitState { .. }
            | LocalGitCloned { .. }
            | LocalGitDiffPreview { .. }
            | LocalGitCommits { .. }
            | LocalGitStashes { .. }
            | LocalGitCommitted { .. }
            | LocalGitBranchList { .. }
            | LocalWorktreeCreated { .. }
            | LocalWorktreeMerged { .. }
            | SubagentCompleted { .. } => {}
            _ => return false,
        }
        // Never let an untrusted node replace a different session's route.
        if opened
            .iter()
            .any(|(id, kind)| self.routes.contains_key(id) && !self.owns(id, uid, nid, *kind))
        {
            return false;
        }
        for (id, kind) in opened {
            self.routes.insert(
                id,
                Route {
                    owner: uid.clone(),
                    node: nid.into(),
                    kind,
                },
            );
        }
        // Attribute replies and unsolicited events to the authenticated socket.
        f.target_node_id = Some(nid.to_owned());
        // Allowlist replayable events only: never store credentials, auth
        // prompts, filesystem contents, terminal bytes or config snapshots.
        if matches!(
            f.payload,
            AcpSpawned { .. }
                | AcpEvent { .. }
                | AcpClosed { .. }
                | SubagentSpawned { .. }
                | SubagentCompleted { .. }
                | SftpTransferQueued { .. }
                | SftpTransferUpdated { .. }
                | SftpQueueState { .. }
                | SftpScopePreview { .. }
        ) {
            let msg = self.replay.entry(uid.clone()).or_default().push(nid, &f);
            self.broadcast(uid, msg);
            return false;
        }
        self.broadcast(
            uid,
            Message::Text(
                serde_json::to_string(&f)
                    .expect("typed control frame")
                    .into(),
            ),
        );
        false
    }
}

#[cfg(test)]
mod replay_tests {
    use super::*;
    fn peer(uid: &str) -> (Peer, mpsc::Receiver<Message>) {
        let (tx, rx) = mpsc::channel(512);
        (
            Peer {
                id: Uuid::new_v4(),
                uid: uid.into(),
                tx,
                stop: CancellationToken::new(),
            },
            rx,
        )
    }
    #[test]
    fn mobile_claim_credentials_are_private_even_with_duplicate_request_ids() {
        let mut relay = Relay::default();
        let (node, mut requests) = peer("owner");
        let (first, mut replies) = peer("owner");
        let (second, mut other) = peer("owner");
        relay.attach_client(first.clone(), "a".into(), None);
        relay.attach_client(second.clone(), "b".into(), None);
        relay.attach(
            node.clone(),
            NodeSummary {
                is_cloud_workspace: false,
                node_id: "n".into(),
                display_name: "test".into(),
                os_info: String::new(),
                online: true,
                security_mode: Default::default(),
                agents: vec![],
                recipes: vec![],
                allowed_roots: vec![],
            },
        );
        let claim = ControlFrame {
            id: "same".into(),
            target_node_id: Some("n".into()),
            payload: MobilePairClaim {
                ticket_id: "ticket".into(),
                pin: "123456".into(),
                device_name: "phone".into(),
                platform: "ios".into(),
                ed25519_pubkey_b64: String::new(),
                x25519_pubkey_b64: String::new(),
            },
        };
        relay.forward(&first, &claim);
        relay.forward(&second, &claim);
        let Message::Text(text) = requests.try_recv().unwrap() else {
            panic!()
        };
        let mut response: ControlFrame = serde_json::from_str(&text).unwrap();
        response.payload = MobilePairClaimed {
            device_id: "phone".into(),
            session_token: "private".into(),
            node_display_name: "n".into(),
            node_ed25519_pubkey_b64: String::new(),
            node_x25519_pubkey_b64: String::new(),
        };
        relay.route_node(&node, "n", response.clone());
        relay.route_node(&node, "n", response);
        let Message::Text(text) = replies.try_recv().unwrap() else {
            panic!()
        };
        let frame: ControlFrame = serde_json::from_str(&text).unwrap();
        assert_eq!(frame.id, claim.id);
        assert!(matches!(frame.payload, MobilePairClaimed { .. }));
        assert!(other.try_recv().is_err() && replies.try_recv().is_err());
        assert!(relay.replay.is_empty());
        // Drain the second client's forwarded claim from the node queue
        let _ = requests.try_recv().unwrap();

        // Same-account MobileHubEnroll routes privately; cross-tenant user is rejected as node_offline
        let (stranger, mut stranger_rx) = peer("stranger");
        relay.attach_client(stranger.clone(), "h_stranger".into(), None);
        let enroll = ControlFrame {
            id: "enroll-1".into(),
            target_node_id: Some("n".into()),
            payload: MobileHubEnroll {
                device_name: "iPhone".into(),
                platform: "ios".into(),
                ed25519_pubkey_b64: "pub".into(),
                x25519_pubkey_b64: "xpub".into(),
            },
        };
        relay.forward(&stranger, &enroll);
        let Message::Text(err_text) = stranger_rx.try_recv().unwrap() else {
            panic!()
        };
        assert!(err_text.contains("node_offline"));
        assert!(requests.try_recv().is_err());

        relay.forward(&first, &enroll);
        let Message::Text(req_text) = requests.try_recv().unwrap() else {
            panic!()
        };
        let mut enroll_resp: ControlFrame = serde_json::from_str(&req_text).unwrap();
        assert!(matches!(enroll_resp.payload, MobileHubEnroll { .. }));
        enroll_resp.payload = MobilePairClaimed {
            device_id: "iphone-1".into(),
            session_token: "hub-secret".into(),
            node_display_name: "n".into(),
            node_ed25519_pubkey_b64: String::new(),
            node_x25519_pubkey_b64: String::new(),
        };
        relay.route_node(&node, "n", enroll_resp);
        let Message::Text(ok_text) = replies.try_recv().unwrap() else {
            panic!()
        };
        let ok_frame: ControlFrame = serde_json::from_str(&ok_text).unwrap();
        assert_eq!(ok_frame.id, "enroll-1");
        assert!(matches!(ok_frame.payload, MobilePairClaimed { .. }));
        assert!(other.try_recv().is_err());
    }
    #[test]
    fn replay_is_bounded_scoped_and_excludes_auth() {
        let mut relay = Relay::default();
        let (node, _) = peer("owner");
        let event = |payload| ControlFrame {
            id: "event".into(),
            target_node_id: None,
            payload,
        };
        for _ in 0..300 {
            relay.route_node(&node, "n", event(SftpQueueState { transfers: vec![] }));
        }
        relay.route_node(
            &node,
            "n",
            event(SshAuthPrompt {
                prompt_id: Uuid::new_v4(),
                host_id: "host".into(),
                prompt: "password".into(),
                echo: false,
            }),
        );
        assert_eq!(relay.replay["owner"].frames.len(), 256);
        let (owner, mut rx) = peer("owner");
        relay.attach_client(owner, "h".into(), Some(298));
        for seq in [299, 300] {
            let Message::Text(text) = rx.try_recv().unwrap() else {
                panic!()
            };
            let v: serde_json::Value = serde_json::from_str(&text).unwrap();
            assert_eq!(v["seq"], seq);
            assert_eq!(v["payload"]["op"], "sftp.queue_state");
        }
        assert!(rx.try_recv().is_err());
        let (other, mut rx) = peer("other");
        relay.attach_client(other, "h2".into(), Some(0));
        assert!(rx.try_recv().is_err());
        let (stale, mut rx) = peer("owner");
        relay.attach_client(stale, "h3".into(), Some(2));
        assert!(matches!(rx.try_recv(),Ok(Message::Text(text)) if text.contains("resume_gap")));
        let (restart, mut rx) = peer("other");
        relay.attach_client(restart, "h4".into(), Some(1));
        assert!(matches!(rx.try_recv(),Ok(Message::Text(text)) if text.contains("resume_gap")));
        relay.detach("n");
        assert!(relay.replay["owner"].frames.is_empty());
    }
}
