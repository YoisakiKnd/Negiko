//! The public name is stable; tenant identity comes only from the authenticated
//! Hub session. No device token, network bridge or shared NodeHandle is involved.
use crate::{App, Hub, HubConfig, relay::Peer};
use anyhow::{Context, Result, ensure};
use axum::extract::ws::Message;
use negiko_node::{NodeHandle, Origin, Packet};
use negiko_protocol::{ControlFrame, ControlOp as Op};
use sqlx::sqlite::SqliteConnectOptions;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Weak},
};
use tokio::sync::{broadcast, mpsc};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub const ID: &str = "cloud-server";

pub struct Storage {
    directory: PathBuf,
    _temporary: Option<tempfile::TempDir>,
}
impl Storage {
    pub fn new(config: &HubConfig) -> Result<Option<Self>> {
        if !config.enable_cloud_workspace {
            return Ok(None);
        }
        let mut temporary = None;
        let directory = if let Some(dir) = &config.cloud_workspaces_dir {
            dir.clone()
        } else if config
            .database_url
            .split('?')
            .next()
            .is_some_and(|s| matches!(s, ":memory:" | "sqlite::memory:" | "sqlite://:memory:"))
            || config.database_url.contains("mode=memory")
        {
            let tmp = tempfile::tempdir()?;
            let path = tmp.path().to_owned();
            temporary = Some(tmp);
            path
        } else {
            let db: SqliteConnectOptions = config.database_url.parse()?;
            db.get_filename()
                .parent()
                .context("missing database parent")?
                .join("cloud-workspaces")
        };
        Ok(Some(Self {
            directory,
            _temporary: temporary,
        }))
    }
}

pub async fn ensure(app: &App, uid: &str) -> Result<()> {
    let Some(storage) = &app.cloud else {
        return Ok(());
    };
    if app.relay.lock().await.has_cloud(uid) {
        return Ok(());
    }
    // Use the same canonical UUID spelling as registration. Never join a
    // username, token, or caller-selected subdirectory onto the storage base.
    ensure!(
        Uuid::parse_str(uid)?.to_string() == uid,
        "invalid tenant id"
    );
    let root = storage.directory.join(uid);
    let node = tokio::task::spawn_blocking(move || -> Result<_> {
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.recursive(true).create(&root)?;
        ensure!(
            root.symlink_metadata()?.is_dir(),
            "invalid tenant directory"
        );
        NodeHandle::cloud_workspace(root)
    })
    .await??;
    let mut relay = app.relay.lock().await;
    if relay.has_cloud(uid) {
        return Ok(());
    }
    let (tx, rx) = mpsc::channel(128);
    let peer = Peer {
        id: Uuid::new_v4(),
        uid: uid.into(),
        tx,
        stop: app.stop.child_token(),
    };
    relay.attach_cloud(peer.clone(), node.summary(ID.into()));
    let weak = Arc::downgrade(app);
    let stop = peer.stop.clone();
    app.tasks.spawn(async move {
        tokio::select! {
            _ = stop.cancelled() => (),
            _ = serve(weak,peer,node,rx) => (),
        }
    });
    Ok(())
}

async fn serve(
    app: Weak<Hub>,
    peer: Peer,
    node: NodeHandle,
    mut requests: mpsc::Receiver<Message>,
) {
    let mut events = node.subscribe();
    let mut jobs = tokio::task::JoinSet::new();
    let mut cancels = HashMap::<String, CancellationToken>::new();
    loop {
        // Open PTYs inline so route registration precedes even immediate
        // stdout/exit. Long-running jobs must not starve input or cancellation.
        let packet = tokio::select! {
            event = events.recv() => match event {
                Ok(p)=>p,
                Err(broadcast::error::RecvError::Lagged(_))=>Packet::error("", "cloud event gap; request a fresh snapshot"),
                Err(broadcast::error::RecvError::Closed)=>break,
            },
            Some(result) = jobs.join_next() => {
                let Ok((id,reply)) = result else {continue};
                cancels.remove(&id);
                reply
            }
            Some(message) = requests.recv() => match message {
                Message::Binary(bytes) => match node.input(Origin::Hub,&bytes).await {
                    Ok(()) => continue,
                    Err(e) => Packet::error("",e),
                },
                Message::Text(text) => {
                    let Ok(frame) = serde_json::from_str::<ControlFrame>(&text) else {continue};
                    match &frame.payload {
                        Op::LocalExecCancel {request_id} => {
                            if let Some(stop) = cancels.get(request_id) {stop.cancel();}
                            Packet::control(&frame.id,Op::Ack)
                        }
                        Op::LocalGitClone {..} | Op::LocalExec {..} | Op::LocalWorkspaceGit {..} => {
                            if jobs.len()>=4 || cancels.contains_key(&frame.id) {
                                Packet::error(&frame.id,"workspace busy")
                            } else {
                                let stop = CancellationToken::new();
                                cancels.insert(frame.id.clone(),stop.clone());
                                let node = node.clone();
                                jobs.spawn(async move {
                                    let id = frame.id.clone();
                                    let reply = tokio::select! {
                                        _ = stop.cancelled()=>Packet::error(&id,"Cancelled"),
                                        reply = node.request(Origin::Hub,frame)=>reply,
                                    };
                                    (id,reply)
                                });
                                continue;
                            }
                        }
                        _ => node.request(Origin::Hub,frame).await,
                    }
                }
                _ => continue,
            }
        };
        let Some(app) = app.upgrade() else { break };
        let mut relay = app.relay.lock().await;
        match packet {
            Packet::Control(frame) => {
                relay.route_node(&peer, ID, *frame);
            }
            Packet::Binary(data) => relay.stdout(&peer, ID, data.to_vec().into()),
        }
    }
}
