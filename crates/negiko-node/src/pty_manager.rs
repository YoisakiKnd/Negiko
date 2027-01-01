use crate::{Bus, Origin, Packet, pty_blocks::Scanner};
use anyhow::{Context, Result, ensure};
use negiko_protocol::{ControlOp as Op, FrameKind, PtySessionInfo, PtySessionKind};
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

#[cfg(unix)]
fn write_shell_file(path: &std::path::Path, content: &str) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, content)?;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    Ok(())
}

#[cfg(unix)]
fn prepare_shell_shim_dir() -> std::io::Result<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("LOGNAME"))
        .unwrap_or_else(|_| "user".into());
    let safe_user: String = user
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        .take(32)
        .collect();
    let dir = std::env::temp_dir().join(format!(
        "negiko-shell-{}",
        if safe_user.is_empty() {
            "user"
        } else {
            &safe_user
        }
    ));
    std::fs::create_dir_all(&dir)?;
    let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    Ok(dir)
}

#[cfg(unix)]
fn build_default_interactive_shell() -> CommandBuilder {
    let default_shell = std::env::var("SHELL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if cfg!(target_os = "macos") {
                "/bin/zsh".into()
            } else {
                "/bin/sh".into()
            }
        });
    let shell_name = std::path::Path::new(&default_shell)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");

    if shell_name == "zsh"
        && let Ok(dir) = prepare_shell_shim_dir()
    {
        let zdot_dir = dir.join("zsh");
        let setup = (|| -> std::io::Result<()> {
            use std::os::unix::fs::PermissionsExt;
            std::fs::create_dir_all(&zdot_dir)?;
            let _ = std::fs::set_permissions(&zdot_dir, std::fs::Permissions::from_mode(0o700));
            write_shell_file(
                &zdot_dir.join("congminal.zsh"),
                negiko_term::shell_integration::ZSH,
            )?;
            write_shell_file(
                &zdot_dir.join(".zshenv"),
                "_negiko_zdot=${NEGIKO_USER_ZDOTDIR:-$HOME}\n\
                 [[ -r \"$_negiko_zdot/.zshenv\" ]] && source \"$_negiko_zdot/.zshenv\"\n",
            )?;
            write_shell_file(
                &zdot_dir.join(".zprofile"),
                "_negiko_zdot=${NEGIKO_USER_ZDOTDIR:-$HOME}\n\
                 [[ -r \"$_negiko_zdot/.zprofile\" ]] && source \"$_negiko_zdot/.zprofile\"\n",
            )?;
            write_shell_file(
                &zdot_dir.join(".zshrc"),
                "if [[ -n ${NEGIKO_USER_ZDOTDIR-} ]]; then\n\
                   export ZDOTDIR=$NEGIKO_USER_ZDOTDIR\n\
                 else\n\
                   unset ZDOTDIR\n\
                 fi\n\
                 _negiko_zdot=${ZDOTDIR:-$HOME}\n\
                 [[ -r \"$_negiko_zdot/.zshrc\" ]] && source \"$_negiko_zdot/.zshrc\"\n\
                 [[ -r \"${NEGIKO_SHIM_ZDOTDIR}/congminal.zsh\" ]] && source \"${NEGIKO_SHIM_ZDOTDIR}/congminal.zsh\"\n\
                 unset _negiko_zdot NEGIKO_USER_ZDOTDIR NEGIKO_SHIM_ZDOTDIR\n",
            )?;
            Ok(())
        })();
        if setup.is_ok() {
            let mut cmd = CommandBuilder::new(&default_shell);
            if cfg!(target_os = "macos") {
                cmd.arg("-l");
            }
            if let Ok(orig) = std::env::var("ZDOTDIR")
                && !orig.is_empty()
            {
                cmd.env("NEGIKO_USER_ZDOTDIR", orig);
            }
            cmd.env("NEGIKO_SHIM_ZDOTDIR", &zdot_dir);
            cmd.env("ZDOTDIR", &zdot_dir);
            return cmd;
        }
    } else if shell_name == "bash"
        && let Ok(dir) = prepare_shell_shim_dir()
    {
        let bash_dir = dir.join("bash");
        let setup = (|| -> std::io::Result<()> {
            use std::os::unix::fs::PermissionsExt;
            std::fs::create_dir_all(&bash_dir)?;
            let _ = std::fs::set_permissions(&bash_dir, std::fs::Permissions::from_mode(0o700));
            write_shell_file(
                &bash_dir.join("congminal.bash"),
                negiko_term::shell_integration::BASH,
            )?;
            write_shell_file(
                &bash_dir.join("bashrc"),
                "[[ -r /etc/profile ]] && source /etc/profile\n\
                 for _negiko_prof in \"$HOME/.bash_profile\" \"$HOME/.bash_login\" \"$HOME/.profile\"; do\n\
                   if [[ -r \"$_negiko_prof\" ]]; then\n\
                     source \"$_negiko_prof\"\n\
                     break\n\
                   fi\n\
                 done\n\
                 unset _negiko_prof\n\
                 [[ -r \"$HOME/.bashrc\" ]] && source \"$HOME/.bashrc\"\n\
                 [[ -r \"${NEGIKO_SHIM_DIR}/congminal.bash\" ]] && source \"${NEGIKO_SHIM_DIR}/congminal.bash\"\n\
                 unset NEGIKO_SHIM_DIR\n",
            )?;
            Ok(())
        })();
        if setup.is_ok() {
            let mut cmd = CommandBuilder::new(&default_shell);
            cmd.arg("--rcfile");
            cmd.arg(bash_dir.join("bashrc"));
            cmd.arg("-i");
            cmd.env("NEGIKO_SHIM_DIR", &bash_dir);
            return cmd;
        }
    }

    CommandBuilder::new_default_prog()
}

#[cfg(not(unix))]
fn build_default_interactive_shell() -> CommandBuilder {
    CommandBuilder::new_default_prog()
}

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
struct Input(Vec<u8>, tokio::sync::oneshot::Sender<std::io::Result<()>>);
struct Session {
    shared: bool,
    scanner: Arc<Mutex<Scanner>>,
    tap: tokio::sync::broadcast::Sender<Arc<[u8]>>,
    shell_pid: Option<u32>,
    screen: Arc<Mutex<ScreenState>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: std::sync::mpsc::SyncSender<Input>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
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

#[derive(Clone)]
pub struct PtyManager {
    bus: Bus,
    pool: Arc<Mutex<HashMap<Uuid, Arc<Session>>>>,
}
impl PtyManager {
    pub(crate) fn new(bus: Bus) -> Self {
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
        let info = metadata(cwd.as_deref(), program.as_deref(), &launch);
        self.spawn(
            move || {
                let mut cmd = if let Some(program) = program {
                    let mut cmd = CommandBuilder::new(program);
                    cmd.args(args);
                    cmd
                } else {
                    ensure!(args.is_empty(), "shell arguments require a program");
                    if launch.opts.shell_integration == Some(false) {
                        CommandBuilder::new_default_prog()
                    } else {
                        build_default_interactive_shell()
                    }
                };
                if let Some(cwd) = cwd {
                    cmd.cwd(cwd);
                }
                configure_pty_env(&mut cmd);
                for (key, value) in launch.opts.extra_env {
                    cmd.env(key, value);
                }
                Ok(cmd)
            },
            size,
            id,
            launch.recipe,
            info,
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
            let mut writer = pair.master.take_writer()?;
            let cmd = build()?;
            let mut child = pair.slave.spawn_command(cmd)?;
            let shell_pid = child.process_id();
            drop(pair.slave);
            let session_id = info.session_id;
            let scanner = Arc::new(Mutex::new(Scanner::new(info)));
            let tap = tokio::sync::broadcast::channel(OUTPUT_WINDOW / CHUNK).0;
            // Blocking PTY writes must never pin a Tokio blocking-pool worker
            // during shutdown. At most one active and one pending input frame.
            let (input, queue) = std::sync::mpsc::sync_channel::<Input>(1);
            std::thread::spawn(move || {
                for Input(data, reply) in queue {
                    if reply.is_closed() {
                        continue;
                    }
                    let result = writer.write_all(&data).and_then(|_| writer.flush());
                    let _ = reply.send(result);
                }
            });
            let session = Session {
                shared: bus.hub.is_some(),
                scanner: scanner.clone(),
                tap: tap.clone(),
                shell_pid,
                screen: screen.clone(),
                master: Mutex::new(pair.master),
                writer: input,
                killer: Mutex::new(child.clone_killer()),
            };
            pool.lock().unwrap().insert(session_id, Arc::new(session));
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
                        scan.publish(&events, &event_id);
                    }
                    if tap.receiver_count() > 0 {
                        let _ = tap.send(Arc::from(data.as_slice()));
                    }
                    {
                        let mut state = screen.lock().unwrap();
                        state.process(&data);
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
                let exit_code = child.wait().ok().map(|status| status.exit_code() as i32);
                // Publish the last output before the close, but do not wait forever
                // if a descendant inherited the slave handle.
                let _ = rx.recv_timeout(Duration::from_secs(1));
                {
                    let mut scan = scanner.lock().unwrap();
                    scan.exit(exit_code);
                    scan.publish(&bus, &id);
                }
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
            .try_send(Input(bytes.to_vec(), reply))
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
        self.session(id)?.killer.lock().unwrap().kill()?;
        Ok(())
    }
    pub fn shutdown(&self) {
        for session in self.pool.lock().unwrap().values() {
            let _ = session.killer.lock().unwrap().kill();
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
