use crate::{Bus, Origin, Packet};
use anyhow::{Context, Result, ensure};
use negiko_protocol::{ControlOp as Op, FrameKind};
use negiko_term::ScreenState;
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::{
    collections::HashMap,
    io::Write,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::broadcast::{Receiver, error::TryRecvError};
use uuid::Uuid;

struct Session {
    shared: bool,
    shell_pid: Option<u32>,
    screen: Arc<Mutex<ScreenState>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
}

#[derive(Clone)]
pub(crate) struct PtyManager {
    bus: Bus,
    pool: Arc<Mutex<HashMap<Uuid, Arc<Session>>>>,
}
impl PtyManager {
    pub fn new(bus: Bus) -> Self {
        Self {
            bus,
            pool: Arc::default(),
        }
    }
    pub fn scoped(&self, origin: crate::Origin) -> Self {
        Self {
            bus: self.bus.scoped(origin),
            pool: self.pool.clone(),
        }
    }
    pub async fn open(
        &self,
        cwd: Option<PathBuf>,
        program: Option<String>,
        args: Vec<String>,
        size: (u16, u16),
        id: String,
        recipe: Option<Uuid>,
    ) -> Result<Uuid> {
        let pool = self.pool.clone();
        let bus = self.bus.clone();
        tokio::task::spawn_blocking(move || {
            let (rows, cols) = size;
            let screen = Arc::new(Mutex::new(ScreenState::new(rows, cols)?));
            let pair = native_pty_system().openpty(PtySize {
                rows,
                cols,
                ..Default::default()
            })?;
            let mut reader = pair.master.try_clone_reader()?;
            let writer = pair.master.take_writer()?;
            let mut cmd = if let Some(program) = program {
                let mut cmd = CommandBuilder::new(program);
                cmd.args(args);
                cmd
            } else {
                ensure!(args.is_empty(), "shell arguments require a program");
                CommandBuilder::new_default_prog()
            };
            if let Some(cwd) = cwd {
                cmd.cwd(cwd);
            }
            cmd.env("PATH", crate::config::enriched_path());
            cmd.env("TERM", "xterm-256color");
            cmd.env("COLORTERM", "truecolor");
            let mut child = pair.slave.spawn_command(cmd)?;
            let shell_pid = child.process_id();
            drop(pair.slave);
            let session_id = Uuid::new_v4();
            let session = Session {
                shared: bus.hub.is_some(),
                shell_pid,
                screen: screen.clone(),
                master: Mutex::new(pair.master),
                writer: Mutex::new(writer),
                killer: Mutex::new(child.clone_killer()),
            };
            pool.lock().unwrap().insert(session_id, Arc::new(session));
            let weak = Arc::downgrade(&pool);
            let events = bus.clone();
            let (drained, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let mut buffer = [0; 16384];
                loop {
                    let n = match reader.read(&mut buffer) {
                        Ok(0) => break,
                        Ok(n) => n,
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    };
                    let mut state = screen.lock().unwrap();
                    state.process(&buffer[..n]);
                    events.send(Packet::binary(
                        FrameKind::PtyStdout,
                        session_id,
                        &buffer[..n],
                    ));
                }
                let _ = drained.send(());
            });
            std::thread::spawn(move || {
                let exit_code = child.wait().ok().map(|status| status.exit_code() as i32);
                // Publish the last output before the close, but do not wait forever
                // if a descendant inherited the slave handle.
                let _ = rx.recv_timeout(Duration::from_secs(1));
                if let Some(pool) = weak.upgrade() {
                    pool.lock().unwrap().remove(&session_id);
                }
                bus.emit(
                    &id,
                    Op::PtyClosed {
                        session_id,
                        exit_code,
                    },
                );
                if let Some(run_id) = recipe {
                    bus.emit(
                        &id,
                        Op::LocalRecipeFinished {
                            run_id,
                            exit_code,
                            output: String::new(),
                        },
                    );
                }
            });
            Ok(session_id)
        })
        .await?
    }
    fn session(&self, id: Uuid) -> Result<Arc<Session>> {
        self.pool
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .context("unknown PTY")
    }
    pub async fn write(&self, id: Uuid, bytes: &[u8]) -> Result<()> {
        let session = self.session(id)?;
        let data = bytes.to_vec();
        tokio::task::spawn_blocking(move || {
            let mut writer = session.writer.lock().unwrap();
            writer.write_all(&data)?;
            writer.flush()
        })
        .await??;
        Ok(())
    }
    pub fn resize(&self, id: Uuid, rows: u16, cols: u16) -> Result<()> {
        let session = self.session(id)?;
        let mut state = session.screen.lock().unwrap();
        let old = state.size();
        state.resize(rows, cols)?;
        if let Err(err) = session.master.lock().unwrap().resize(PtySize {
            rows,
            cols,
            ..Default::default()
        }) {
            state.resize(old.0, old.1)?;
            return Err(err);
        }
        Ok(())
    }
    pub fn snapshot(
        &self,
        id: Uuid,
        origin: Origin,
        receiver: Option<&Receiver<Packet>>,
    ) -> Result<(Packet, usize)> {
        let session = self.session(id)?;
        ensure!(origin == Origin::Local || session.shared, "private PTY");
        let state = session.screen.lock().unwrap();
        // The reader publishes raw output under this same lock. Mark the
        // precise queue boundary already reflected in this repaint.
        let pending = receiver.map_or(0, |rx| rx.len());
        Ok((
            Packet::binary(FrameKind::ScreenSnapshot, id, &state.encode_snapshot()),
            pending,
        ))
    }
    /// Rebase a lagged subscriber without replaying old output over the new
    /// grids. PTY readers hold the same locks through process() and publish().
    /// Keep surviving control frames, in order. No network I/O under locks.
    pub fn recover(&self, origin: Origin, events: &mut Receiver<Packet>) -> Vec<Packet> {
        let pool = self.pool.lock().unwrap();
        let screens: Vec<_> = pool
            .iter()
            .filter(|(_, session)| origin == Origin::Local || session.shared)
            .map(|(&id, session)| (id, session.screen.lock().unwrap()))
            .collect();
        let mut packets = Vec::new();
        let mut pending = events.len();
        while pending > 0 {
            match events.try_recv() {
                Ok(packet) => {
                    if matches!(packet, Packet::Control(_)) {
                        packets.push(packet);
                    }
                    pending -= 1;
                }
                Err(TryRecvError::Lagged(skipped)) => {
                    pending = pending.saturating_sub(skipped as usize)
                }
                Err(TryRecvError::Empty | TryRecvError::Closed) => break,
            }
        }
        packets.extend(screens.into_iter().map(|(id, screen)| {
            Packet::binary(FrameKind::ScreenSnapshot, id, &screen.encode_snapshot())
        }));
        packets
    }
    pub fn foreground(&self, id: Uuid) -> Result<Option<String>> {
        let session = self.session(id)?;
        let master = session.master.lock().unwrap();
        Ok(crate::pty_foreground::query_foreground(
            master.as_ref(),
            session.shell_pid,
        ))
    }
    pub fn close(&self, id: Uuid) -> Result<()> {
        self.session(id)?.killer.lock().unwrap().kill()?;
        Ok(())
    }
    pub fn shutdown(&self) {
        for session in self.pool.lock().unwrap().values() {
            let _ = session.killer.lock().unwrap().kill();
        }
    }
}
