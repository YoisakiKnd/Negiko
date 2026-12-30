//! Session-owned ACP terminals. The process guard lives in the waiter, not
//! the map: dropping the runtime also kills groups with outstanding waiters.
use crate::{Origin, cli_host::Host, config::enriched_path};
use agent_client_protocol as acp;
use anyhow::{Context, Result, ensure};
use negiko_protocol::{PermissionKind, PermissionOption, SecurityMode};
use std::{cell::RefCell, collections::VecDeque, process::Stdio, rc::Rc};
use tokio::{
    io::AsyncReadExt,
    process::Command,
    sync::{oneshot, watch},
};

type Status = acp::TerminalExitStatus;
#[derive(Default)]
struct Tail {
    bytes: VecDeque<u8>,
    truncated: bool,
    limit: usize,
}
impl Tail {
    fn append(&mut self, data: &[u8]) {
        self.bytes.extend(data);
        if self.bytes.len() > self.limit {
            self.truncated = true;
            self.bytes.drain(..self.bytes.len() - self.limit);
            while self.bytes.front().is_some_and(|b| b & 0xc0 == 0x80) {
                self.bytes.pop_front();
            }
        }
    }
}

#[cfg(unix)]
struct Group(rustix::process::Pid);
#[cfg(unix)]
impl Drop for Group {
    fn drop(&mut self) {
        let _ = rustix::process::kill_process_group(self.0, rustix::process::Signal::KILL);
    }
}

pub(super) struct Terminal {
    tail: Rc<RefCell<Tail>>,
    kill: Option<oneshot::Sender<()>>,
    pub status: watch::Receiver<Option<Status>>,
}
impl Terminal {
    pub async fn create(host: &Host, args: acp::CreateTerminalRequest) -> Result<Self> {
        let cwd = match args.cwd {
            Some(path) => host.cwd.join(path).canonicalize()?,
            None => host.cwd.clone(),
        };
        ensure!(
            cwd.is_dir() && cwd.starts_with(&host.cwd),
            "outside ACP workspace"
        );
        if host.origin == Origin::Hub {
            let mode = host.policy.borrow().mode;
            if mode == SecurityMode::PromptHighRisk {
                let detail = format!(
                    "{:?} {:?} in {:?} (env keys: {:?})",
                    args.command,
                    args.args,
                    cwd,
                    args.env.iter().map(|v| &v.name).collect::<Vec<_>>()
                );
                let choice = host
                    .ask(
                        "terminal".into(),
                        "Run terminal command".into(),
                        detail,
                        vec![
                            PermissionOption {
                                id: "once".into(),
                                label: "Run once".into(),
                                kind: PermissionKind::AllowOnce,
                            },
                            PermissionOption {
                                id: "deny".into(),
                                label: "Deny".into(),
                                kind: PermissionKind::Deny,
                            },
                        ],
                    )
                    .await?;
                ensure!(choice.kind == PermissionKind::AllowOnce, "terminal denied");
            }
            ensure!(
                host.policy.borrow().mode != SecurityMode::LocalOnly,
                "node is local only"
            );
        }
        ensure!(cwd.canonicalize()? == cwd, "terminal cwd changed");
        let limit = args
            .output_byte_limit
            .unwrap_or(256 * 1024)
            .min(8 * 1024 * 1024) as usize;
        let tail = Rc::new(RefCell::new(Tail {
            limit,
            ..Default::default()
        }));
        let mut cmd = Command::new(args.command);
        cmd.args(args.args)
            .current_dir(cwd)
            .stdin(Stdio::null())
            .env("PATH", enriched_path())
            .envs(args.env.into_iter().map(|e| (e.name, e.value)))
            .kill_on_drop(true);
        #[cfg(unix)]
        let mut reader = {
            let (writer, reader) = tokio::net::unix::pipe::pipe()?;
            let writer = writer.into_blocking_fd()?;
            cmd.process_group(0)
                .stdout(writer.try_clone()?)
                .stderr(writer);
            reader
        };
        #[cfg(not(unix))]
        let mut reader = {
            let (reader, writer) = std::io::pipe()?;
            cmd.stdout(writer.try_clone()?).stderr(writer);
            use std::os::windows::io::OwnedHandle;
            tokio::fs::File::from_std(std::fs::File::from(OwnedHandle::from(reader)))
        };
        let mut child = cmd.spawn()?;
        #[cfg(unix)]
        let group = Group(
            rustix::process::Pid::from_raw(child.id().context("missing pid")? as i32)
                .context("invalid pid")?,
        );
        let (kill, stop) = oneshot::channel();
        let (done, status) = watch::channel(None);
        let output = tail.clone();
        tokio::task::spawn_local(async move {
            let drain = async {
                let mut buf = [0; 8192];
                while let Ok(n) = reader.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    output.borrow_mut().append(&buf[..n]);
                }
            };
            let wait = async {
                let result = tokio::select! {
                    result = child.wait() => result,
                    _ = stop => {
                        #[cfg(unix)]
                        let _ = rustix::process::kill_process_group(
                            group.0,
                            rustix::process::Signal::KILL,
                        );
                        let _ = child.start_kill();
                        child.wait().await
                    }
                };
                // Descendants can hold the pipe open after the parent exits.
                #[cfg(unix)]
                drop(group);
                result
            };
            let (result, ()) = tokio::join!(wait, drain);
            if let Ok(exit) = result {
                let status = Status::new().exit_code(exit.code().map(|code| code as u32));
                #[cfg(unix)]
                let status = {
                    use std::os::unix::process::ExitStatusExt;
                    status.signal(exit.signal().map(|s| s.to_string()))
                };
                let _ = done.send(Some(status));
            }
        });
        Ok(Self {
            tail,
            kill: Some(kill),
            status,
        })
    }
    pub fn output(&self) -> acp::TerminalOutputResponse {
        let mut tail = self.tail.borrow_mut();
        let text = String::from_utf8_lossy(tail.bytes.make_contiguous()).into_owned();
        let start = text.ceil_char_boundary(text.len().saturating_sub(tail.limit));
        acp::TerminalOutputResponse::new(&text[start..], tail.truncated || start > 0)
            .exit_status(self.status.borrow().clone())
    }
    pub fn kill(&mut self) {
        if let Some(kill) = self.kill.take() {
            let _ = kill.send(());
        }
    }
}
impl Drop for Terminal {
    fn drop(&mut self) {
        self.kill();
    }
}
