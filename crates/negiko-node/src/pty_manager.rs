use crate::{
    Bus, Origin, Packet,
    pty_blocks::{History, Scanner},
};
use anyhow::{Context, Result, ensure};
use negiko_protocol::{ControlOp as Op, FrameKind, PtySessionInfo, PtySessionKind};
use negiko_term::ScreenState;
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::{
    collections::{HashMap, VecDeque},
    io::Write,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::broadcast::{Receiver, error::TryRecvError};
use uuid::Uuid;

const SCRUB_TERMINAL_ENV: &[&str] = &[
    "GHOSTTY_RESOURCES_DIR",
    "GHOSTTY_BIN_DIR",
    "GHOSTTY_SHELL_FEATURES",
    "ITERM_SESSION_ID",
    "ITERM_PROFILE",
    "WEZTERM_EXECUTABLE",
    "WEZTERM_PANE",
    "KITTY_WINDOW_ID",
    "KITTY_PID",
    "ALACRITTY_WINDOW_ID",
    "TERM_SESSION_ID",
    "VSCODE_INJECTION",
];

fn configure_pty_env(cmd: &mut CommandBuilder) {
    for key in SCRUB_TERMINAL_ENV {
        cmd.env_remove(key);
    }
    cmd.env("PATH", crate::config::enriched_path());
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "Negiko");
    cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    cmd.env("LC_TERMINAL", "Negiko");
    cmd.env("LC_TERMINAL_VERSION", env!("CARGO_PKG_VERSION"));
}

const CHUNK: usize = 8192;
const OUTPUT_WINDOW: usize = 1024 * 1024;
struct Input(Vec<u8>, Option<tokio::sync::oneshot::Sender<std::io::Result<()>>>);
struct Session {
    shared: bool,
    #[cfg(unix)]
    acp: bool,
    scanner: Arc<Mutex<Scanner>>,
    tap: tokio::sync::broadcast::Sender<Arc<[u8]>>,
    shell_pid: Option<u32>,
    screen: Arc<Mutex<ScreenState>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: std::sync::mpsc::SyncSender<Input>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
}

impl Session {
    fn kill(&self) -> std::io::Result<()> {
        #[cfg(unix)]
        if self.acp && kill_group(self.shell_pid) {
            return Ok(());
        }
        self.killer.lock().unwrap().kill()
    }
}
#[cfg(unix)]
fn kill_group(pid: Option<u32>) -> bool {
    use rustix::process::{Pid, Signal, kill_process_group};
    // portable-pty calls setsid before exec. Never signal a group derived
    // from foreground terminal input or from an untrusted client.
    pid.and_then(|p| Pid::from_raw(p as i32))
        .is_some_and(|p| kill_process_group(p, Signal::KILL).is_ok())
}

fn wait_child(child: &mut dyn portable_pty::Child) -> (Option<i32>, Option<String>) {
    // portable-pty's portable status translates signal numbers to localized
    // messages. ACP previously reported the original Unix number.
    #[cfg(unix)]
    if let Some(native) = child.downcast_mut::<std::process::Child>() {
        use std::os::unix::process::ExitStatusExt;
        if let Ok(status) = native.wait() {
            return (status.code(), status.signal().map(|s| s.to_string()));
        }
        return (None, None);
    }
    match child.wait() {
        Ok(s) => (Some(s.exit_code() as i32), s.signal().map(str::to_owned)),
        Err(_) => (None, None),
    }
}

#[derive(Debug, Default)]
pub struct PtyOpenOptions {
    pub kind: PtySessionKind,
    pub owner_agent_session_id: Option<Uuid>,
    pub title: Option<String>,
    pub extra_env: Vec<(String, String)>,
    pub shell_integration: Option<bool>,
}

#[derive(Default)]
struct Launch {
    opts: PtyOpenOptions,
    recipe: Option<Uuid>,
    ssh: Option<(String, String)>,
}

fn metadata(
    cwd: Option<&std::path::Path>,
    program: Option<&str>,
    launch: &Launch,
) -> PtySessionInfo {
    let opts = &launch.opts;
    PtySessionInfo {
        session_id: Uuid::new_v4(),
        cwd: launch
            .ssh
            .as_ref()
            .map(|(_, cwd)| cwd.clone())
            .unwrap_or_else(|| {
                cwd.map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or_default()
            }),
        ssh_host_id: launch.ssh.as_ref().map(|(id, _)| id.clone()),
        title: opts
            .title
            .clone()
            .unwrap_or_else(|| program.unwrap_or("Shell").to_string()),
        kind: opts.kind,
        owner_agent_session_id: opts.owner_agent_session_id,
        shell_integration: Default::default(),
        pinned: false,
        created_at_ms: chrono::Utc::now().timestamp_millis() as u64,
        exited: false,
        exit_code: None,
    }
}

struct Archive {
    session_id: Uuid,
    shared: bool,
    history: History,
}

#[derive(Clone)]
pub struct PtyManager {
    bus: Bus,
    capture: Option<Arc<crate::acp_terminal::Capture>>,
    shell: crate::shell_inject::Integration,
    pool: Arc<Mutex<HashMap<Uuid, Arc<Session>>>>,
    recent: Arc<Mutex<VecDeque<Archive>>>,
}
impl PtyManager {
    pub(crate) fn new(bus: Bus, shell: crate::shell_inject::Integration) -> Self {
        Self {
            bus,
            capture: None,
            shell,
            pool: Arc::default(),
            recent: Arc::default(),
        }
    }
    pub fn scoped(&self, origin: crate::Origin) -> Self {
        Self {
            bus: self.bus.scoped(origin),
            capture: None,
            shell: self.shell.clone(),
            pool: self.pool.clone(),
            recent: self.recent.clone(),
        }
    }
    pub(super) fn capturing(mut self, capture: Arc<crate::acp_terminal::Capture>) -> Self {
        self.capture = Some(capture);
        self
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
        self.launch(
            cwd,
            program,
            args,
            size,
            id,
            Launch {
                recipe,
                ..Default::default()
            },
        )
        .await
    }
    pub async fn open_with(
        &self,
        cwd: Option<PathBuf>,
        program: Option<String>,
        args: Vec<String>,
        size: (u16, u16),
        id: String,
        opts: PtyOpenOptions,
    ) -> Result<Uuid> {
        self.launch(
            cwd,
            program,
            args,
            size,
            id,
            Launch {
                opts,
                ..Default::default()
            },
        )
        .await
    }
    pub async fn open_ssh(
        &self,
        host: String,
        cwd: String,
        program: String,
        args: Vec<String>,
        size: (u16, u16),
        id: String,
    ) -> Result<Uuid> {
        self.launch(
            None,
            Some(program),
            args,
            size,
            id,
            Launch {
                ssh: Some((host, cwd)),
                ..Default::default()
            },
        )
        .await
    }
    async fn launch(
        &self,
        cwd: Option<PathBuf>,
        program: Option<String>,
        args: Vec<String>,
        size: (u16, u16),
        id: String,
        launch: Launch,
    ) -> Result<Uuid> {
        let mut info = metadata(cwd.as_deref(), program.as_deref(), &launch);
        if let Some(capture) = &self.capture {
            info.session_id = capture.id;
        }
        let allow_local_files = launch.ssh.is_none();
        let shell = self.shell.clone();
        self.spawn(
            move || {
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
                configure_pty_env(&mut cmd);
                for (key, value) in launch.opts.extra_env {
                    cmd.env(key, value);
                }
                if cmd.is_default_prog() {
                    shell.inject(&mut cmd, launch.opts.shell_integration);
                }
                Ok(cmd)
            },
            size,
            id,
            launch.recipe,
            info,
            allow_local_files,
        )
        .await
    }

    pub async fn open_confined(
        &self,
        root: &std::path::Path,
        cwd: PathBuf,
        program: Option<String>,
        args: Vec<String>,
        size: (u16, u16),
        id: String,
    ) -> Result<Uuid> {
        let root = root.to_owned();
        ensure!(
            self.pool.lock().unwrap().len() < 16,
            "cloud terminal limit reached"
        );
        let info = metadata(Some(&cwd), program.as_deref(), &Launch::default());
        self.spawn(
            move || {
                let program = program
                    .as_deref()
                    .filter(|p| !p.is_empty())
                    .unwrap_or("/bin/sh");
                ensure!(!program.starts_with('-'), "invalid terminal program");
                let launcher = crate::sandbox::confined(&root, crate::sandbox::Process::Terminal)?;
                let launcher = launcher.as_std();
                let mut cmd = CommandBuilder::new(launcher.get_program());
                cmd.args(launcher.get_args());
                // Resolve the requested subdirectory *after* confinement, including
                // in bwrap's private mount namespace. Never interpolate arguments.
                cmd.args([
                    "/bin/sh",
                    "-c",
                    r#"cd "$1" || exit 1; shift; exec "$@""#,
                    "negiko",
                ]);
                cmd.arg(cwd);
                cmd.arg(program);
                cmd.args(args);
                cmd.cwd(&root);
                cmd.env_clear();
                cmd.env("SHELL", "/bin/sh");
                cmd.env("HOME", &root);
                cmd.env("TMPDIR", &root);
                cmd.env("PATH", "/usr/bin:/bin");
                cmd.env("TERM", "xterm-256color");
                Ok(cmd)
            },
            size,
            id,
            None,
            info,
            false,
        )
        .await
    }
    async fn spawn(
        &self,
        build: impl FnOnce() -> Result<CommandBuilder> + Send + 'static,
        size: (u16, u16),
        id: String,
        recipe: Option<Uuid>,
        info: PtySessionInfo,
        allow_local_files: bool,
    ) -> Result<Uuid> {
        let pool = self.pool.clone();
        let recent = Arc::downgrade(&self.recent);
        let capture = self.capture.clone();
        let bus = self.bus.clone();
        tokio::task::spawn_blocking(move || {
            let (rows, cols) = size;
            let mut init_screen = ScreenState::new(rows, cols)?;
            init_screen.set_allow_local_files(allow_local_files);
            let screen = Arc::new(Mutex::new(init_screen));
            let pair = native_pty_system().openpty(PtySize {
                rows,
                cols,
                pixel_width: cols.saturating_mul(9),
                pixel_height: rows.saturating_mul(20),
            })?;
            let mut reader = pair.master.try_clone_reader()?;
            let mut writer = pair.master.take_writer()?;
            let cmd = build()?;
            let mut child = pair.slave.spawn_command(cmd)?;
            let shell_pid = child.process_id();
            drop(pair.slave);
            let session_id = info.session_id;
            let agent = info.kind != PtySessionKind::Shell;
            let mut scan = Scanner::new(info);
            if capture.is_some() {
                scan.plain = Some(Vec::new());
            }
            let scanner = Arc::new(Mutex::new(scan));
            let tap = tokio::sync::broadcast::channel(OUTPUT_WINDOW / CHUNK).0;
            // Blocking PTY writes must never pin a Tokio blocking-pool worker
            // during shutdown. Buffered so terminal query replies never stall output.
            let (input, queue) = std::sync::mpsc::sync_channel::<Input>(64);
            let reply_writer = input.clone();
            std::thread::spawn(move || {
                for Input(data, reply) in queue {
                    if reply.as_ref().is_some_and(|tx| tx.is_closed()) {
                        continue;
                    }
                    let result = writer.write_all(&data).and_then(|_| writer.flush());
                    if let Some(reply) = reply {
                        let _ = reply.send(result);
                    }
                }
            });
            let session = Session {
                shared: bus.hub.is_some(),
                #[cfg(unix)]
                acp: capture.is_some(),
                scanner: scanner.clone(),
                tap: tap.clone(),
                shell_pid,
                screen: screen.clone(),
                master: Mutex::new(pair.master),
                writer: input,
                killer: Mutex::new(child.clone_killer()),
            };
            let session = Arc::new(session);
            pool.lock().unwrap().insert(session_id, session.clone());
            if agent {
                bus.emit(
                    &id,
                    Op::PtySessionUpdated {
                        session: scanner.lock().unwrap().info.clone(),
                    },
                );
            }
            if capture.as_ref().is_some_and(|c| c.stopped()) {
                let _ = session.kill();
            }
            let output_capture = capture.clone();
            let weak = Arc::downgrade(&pool);
            let events = bus.clone();
            let event_id = id.clone();
            let monitor = scanner.clone();
            let (drained, rx) = std::sync::mpsc::channel();
            // A full byte window blocks the reader, propagating pressure to
            // the kernel PTY instead of discarding bytes before screen parsing.
            let (send, output) =
                std::sync::mpsc::sync_channel::<Vec<u8>>(OUTPUT_WINDOW / CHUNK - 2);
            std::thread::spawn(move || {
                let mut buffer = [0; CHUNK];
                loop {
                    let n = match reader.read(&mut buffer) {
                        Ok(0) => break,
                        Ok(n) => n,
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    };
                    if send.send(buffer[..n].to_vec()).is_err() {
                        break;
                    }
                }
            });
            std::thread::spawn(move || {
                let mut parser = negiko_term::vt::Parser::new();
                while let Ok(mut data) = output.recv() {
                    // Coalesce a burst for at most 1ms. Bound both publication
                    // rate and bytes retained per slot in the broadcast ring.
                    let until = std::time::Instant::now() + Duration::from_millis(1);
                    while data.len() < CHUNK {
                        let Ok(next) = output.recv_timeout(
                            until.saturating_duration_since(std::time::Instant::now()),
                        ) else {
                            break;
                        };
                        data.extend(next);
                    }
                    {
                        let mut scan = monitor.lock().unwrap();
                        if scan.info.exited {
                            break;
                        }
                        parser.advance(&mut *scan, &data);
                        if let (Some(capture), Some(plain)) = (&output_capture, &mut scan.plain) {
                            capture.append(plain);
                            plain.clear();
                        }
                        scan.publish(&events, &event_id);
                    }
                    if tap.receiver_count() > 0 {
                        let _ = tap.send(Arc::from(data.as_slice()));
                    }
                    {
                        let mut state = screen.lock().unwrap();
                        state.process(&data);
                        let resp = state.take_response();
                        if !resp.is_empty() {
                            let _ = reply_writer.try_send(Input(resp, None));
                        }
                        events.send(Packet::binary(FrameKind::PtyStdout, session_id, &data));
                    }
                    if data.len() >= CHUNK {
                        std::thread::sleep(
                            until.saturating_duration_since(std::time::Instant::now()),
                        );
                    }
                }
                let _ = drained.send(());
            });
            std::thread::spawn(move || {
                let (exit_code, signal) = wait_child(child.as_mut());
                #[cfg(unix)]
                if capture.is_some() {
                    kill_group(shell_pid);
                }
                // Publish the last output before the close, but do not wait forever
                // if a descendant inherited the slave handle.
                let _ =
                    rx.recv_timeout(Duration::from_secs(if capture.is_some() { 10 } else { 1 }));
                {
                    let mut scan = scanner.lock().unwrap();
                    scan.exit(exit_code);
                    scan.publish(&bus, &id);
                }
                if let Some(pool) = weak.upgrade() {
                    let mut pool = pool.lock().unwrap();
                    pool.remove(&session_id);
                    // Short-lived commands can exit before the UI receives D.
                    // Retain only block data, never the PTY or its grid.
                    let history = std::mem::take(&mut scanner.lock().unwrap().history);
                    if history.len() > 0
                        && let Some(recent) = recent.upgrade()
                    {
                        let mut recent = recent.lock().unwrap();
                        recent.push_back(Archive {
                            session_id,
                            shared: bus.hub.is_some(),
                            history,
                        });
                        while recent.iter().map(|a| a.history.len()).sum::<usize>() > 200 {
                            recent.pop_front();
                        }
                    }
                }
                if let Some(capture) = capture {
                    capture.finish(exit_code, signal);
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
    pub fn subscribe_output(&self, id: Uuid) -> Result<Receiver<Arc<[u8]>>> {
        Ok(self.session(id)?.tap.subscribe())
    }
    pub fn list(&self) -> Vec<PtySessionInfo> {
        self.list_for(Origin::Local)
    }
    pub fn list_for(&self, origin: Origin) -> Vec<PtySessionInfo> {
        let mut sessions: Vec<_> = self
            .pool
            .lock()
            .unwrap()
            .values()
            .filter(|s| origin == Origin::Local || s.shared)
            .map(|s| s.scanner.lock().unwrap().info.clone())
            .collect();
        sessions.sort_by_key(|s| (s.created_at_ms, s.session_id));
        sessions
    }
    pub fn info(&self, id: Uuid) -> Result<PtySessionInfo> {
        Ok(self.session(id)?.scanner.lock().unwrap().info.clone())
    }
    fn visible(&self, id: Uuid, origin: Origin) -> Result<Arc<Session>> {
        let s = self.session(id)?;
        ensure!(origin == Origin::Local || s.shared, "private PTY");
        Ok(s)
    }
    pub fn set_meta(
        &self,
        id: Uuid,
        origin: Origin,
        request: &str,
        title: Option<String>,
        pinned: Option<bool>,
    ) -> Result<()> {
        ensure!(
            title.as_ref().is_none_or(|t| t.len() <= 4096),
            "title exceeds limit"
        );
        let s = self.visible(id, origin)?;
        let mut scan = s.scanner.lock().unwrap();
        ensure!(!scan.info.exited, "PTY exited");
        scan.set_meta(title, pinned);
        let scope = if s.shared { Origin::Hub } else { Origin::Local };
        scan.publish(&self.bus.scoped(scope), request);
        Ok(())
    }
    pub fn query(&self, id: Uuid, origin: Origin, block_id: Uuid, max: Option<u64>) -> Result<Op> {
        if let Some(s) = self.pool.lock().unwrap().get(&id) {
            ensure!(origin == Origin::Local || s.shared, "private PTY");
            return s.scanner.lock().unwrap().history.query(block_id, max);
        }
        self.recent
            .lock()
            .unwrap()
            .iter()
            .find(|a| a.session_id == id && (origin == Origin::Local || a.shared))
            .context("unknown PTY")?
            .history
            .query(block_id, max)
    }
    pub async fn paste(&self, id: Uuid, origin: Origin, text: &str) -> Result<()> {
        let bytes = self
            .visible(id, origin)?
            .scanner
            .lock()
            .unwrap()
            .paste(text)?;
        self.write(id, &bytes).await
    }
    pub async fn write(&self, id: Uuid, bytes: &[u8]) -> Result<()> {
        let session = self.session(id)?;
        ensure!(bytes.len() <= 4 * 1024 * 1024, "PTY input exceeds limit");
        let (reply, done) = tokio::sync::oneshot::channel();
        session
            .writer
            .try_send(Input(bytes.to_vec(), Some(reply)))
            .map_err(|_| anyhow::anyhow!("PTY input busy or closed"))?;
        tokio::time::timeout(Duration::from_millis(500), done)
            .await
            .context("PTY write timed out")???;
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
            pixel_width: cols.saturating_mul(9),
            pixel_height: rows.saturating_mul(20),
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
    pub fn live_cwd(&self, id: Uuid, origin: Origin) -> Result<Option<String>> {
        let session = self.session(id)?;
        ensure!(origin == Origin::Local || session.shared, "private PTY");
        Ok(session
            .shell_pid
            .and_then(negiko_monitor::process_cwd)
            .map(|p| p.to_string_lossy().into_owned()))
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
        self.session(id)?.kill()?;
        Ok(())
    }
    pub fn shutdown(&self) {
        for session in self.pool.lock().unwrap().values() {
            let _ = session.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    #[test]
    fn paste_rejects_controls_and_tracks_bracketed_mode() {
        let mut scan = Scanner::new(metadata(None, None, &Launch::default()));
        let mut parser = negiko_term::vt::Parser::new();
        for invalid in ["a\rb", "a\nb\n", "\x1b[201~", &"界".repeat(5462)] {
            assert!(scan.paste(invalid).is_err());
        }
        assert_eq!(scan.paste(&"a".repeat(16384)).unwrap().len(), 16384);
        assert_eq!(scan.paste("a\nb").unwrap(), b"a\nb");
        parser.advance(&mut scan, b"\x1b[?20");
        parser.advance(&mut scan, b"04h");
        assert_eq!(scan.paste("a\nb").unwrap(), b"\x1b[200~a\nb\x1b[201~");
        parser.advance(&mut scan, b"\x1b[?2004l");
        assert_eq!(scan.paste("abc").unwrap(), b"abc");
    }

    #[test]
    fn configure_pty_env_sets_negiko_and_scrubs_outer_terminal_vars() {
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.env("GHOSTTY_RESOURCES_DIR", "/Applications/Ghostty.app");
        cmd.env("ITERM_SESSION_ID", "w0t0p0:12345");
        cmd.env("KITTY_WINDOW_ID", "7");
        configure_pty_env(&mut cmd);
        assert_eq!(cmd.get_env("TERM_PROGRAM"), Some(OsStr::new("Negiko")));
        assert_eq!(cmd.get_env("LC_TERMINAL"), Some(OsStr::new("Negiko")));
        assert_eq!(cmd.get_env("COLORTERM"), Some(OsStr::new("truecolor")));
        assert_eq!(cmd.get_env("GHOSTTY_RESOURCES_DIR"), None);
        assert_eq!(cmd.get_env("ITERM_SESSION_ID"), None);
        assert_eq!(cmd.get_env("KITTY_WINDOW_ID"), None);
    }
}
