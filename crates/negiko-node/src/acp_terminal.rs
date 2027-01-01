//! Session-owned ACP handles over the shared PTY pool. A handle retains its
//! bounded output and exit status until release, not the master PTY or grid.
use crate::{Origin, PtyManager, cli_host::Host, pty_blocks::Tail, pty_manager::PtyOpenOptions};
use agent_client_protocol as acp;
use anyhow::{Result, ensure};
use negiko_protocol::{PermissionKind, PermissionOption, PtySessionKind, SecurityMode};
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::sync::watch;
use uuid::Uuid;

type Status = acp::TerminalExitStatus;

pub(super) struct Capture {
    pub id: Uuid,
    tail: Mutex<Tail>,
    limit: usize,
    stopped: AtomicBool,
    done: watch::Sender<Option<Status>>,
}
impl Capture {
    pub fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }
    pub fn append(&self, bytes: &[u8]) {
        self.tail.lock().unwrap().append(bytes, self.limit);
    }
    pub fn finish(&self, code: Option<i32>, signal: Option<String>) {
        self.done.send_replace(Some(
            Status::new()
                .exit_code(code.map(|c| c as u32))
                .signal(signal),
        ));
    }
}

pub(super) struct Terminal {
    pub id: Uuid,
    pool: PtyManager,
    capture: Arc<Capture>,
    pub status: watch::Receiver<Option<Status>>,
}
impl Terminal {
    pub async fn create(host: &Host, args: acp::CreateTerminalRequest) -> Result<Self> {
        let cwd = match &args.cwd {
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
        let request = host.id.borrow().clone();
        Self::start(host.ptys.clone(), host.sid, request, cwd, args).await
    }
    async fn start(
        pool: PtyManager,
        owner: Uuid,
        request: String,
        cwd: PathBuf,
        args: acp::CreateTerminalRequest,
    ) -> Result<Self> {
        let limit = args
            .output_byte_limit
            .unwrap_or(256 * 1024)
            .min(8 * 1024 * 1024) as usize;
        let (done, status) = watch::channel(None);
        let id = Uuid::new_v4();
        let capture = Arc::new(Capture {
            id,
            tail: Mutex::default(),
            limit,
            stopped: AtomicBool::new(false),
            done,
        });
        // Arm Drop before awaiting the blocking spawn, including cancellation.
        let terminal = Self {
            id,
            pool: pool.clone(),
            capture: capture.clone(),
            status,
        };
        pool.capturing(capture)
            .open_with(
                Some(cwd),
                Some(args.command),
                args.args,
                (24, 100),
                request,
                PtyOpenOptions {
                    kind: PtySessionKind::AgentExec,
                    owner_agent_session_id: Some(owner),
                    extra_env: args.env.into_iter().map(|e| (e.name, e.value)).collect(),
                    shell_integration: Some(false),
                    ..Default::default()
                },
            )
            .await?;
        Ok(terminal)
    }
    pub fn output(&self) -> acp::TerminalOutputResponse {
        let status = self.status.borrow().clone();
        let (text, truncated) = self.capture.tail.lock().unwrap().read(self.capture.limit);
        acp::TerminalOutputResponse::new(text, truncated).exit_status(status)
    }
    pub fn kill(&mut self) {
        if !self.capture.stopped.swap(true, Ordering::AcqRel) && self.status.borrow().is_none() {
            let _ = self.pool.close(self.id);
        }
    }
}
impl Drop for Terminal {
    fn drop(&mut self) {
        self.kill();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::{NodeHandle, Packet};
    use negiko_protocol::{ControlFrame, ControlOp as Op};

    #[tokio::test]
    async fn acp_takeover_tail_and_release() {
        let node = NodeHandle::new(Default::default()).unwrap();
        let pool = node.0.ptys.scoped(Origin::Local);
        let owner = Uuid::new_v4();
        let dir = tempfile::tempdir().unwrap();
        let open = |script: &str| {
            Terminal::start(
                pool.clone(),
                owner,
                "acp".into(),
                dir.path().into(),
                acp::CreateTerminalRequest::new("sid", "/bin/sh")
                    .args(vec!["-c".into(), script.to_owned()])
                    .output_byte_limit(8),
            )
        };
        let mut term = open(r#"read word; printf '\033[31m123456%s\033[0m' "$word"; exit 7"#)
            .await
            .unwrap();
        let Packet::Control(frame) = node
            .request(
                Origin::Local,
                ControlFrame {
                    id: "list".into(),
                    target_node_id: None,
                    payload: Op::PtyList,
                },
            )
            .await
        else {
            panic!()
        };
        let Op::PtyEntries { sessions } = frame.payload else {
            panic!()
        };
        assert_eq!(sessions[0].session_id, term.id);
        assert_eq!(sessions[0].kind, PtySessionKind::AgentExec);
        assert_eq!(sessions[0].owner_agent_session_id, Some(owner));
        let mut tap = pool.subscribe_output(term.id).unwrap();
        pool.write(term.id, b"abc\r").await.unwrap();
        let wait = |mut status: watch::Receiver<Option<Status>>| async move {
            tokio::time::timeout(
                std::time::Duration::from_secs(5),
                status.wait_for(Option::is_some),
            )
            .await
            .unwrap()
            .unwrap()
            .clone()
            .unwrap()
        };
        assert_eq!(wait(term.status.clone()).await.exit_code, Some(7));
        assert!(tap.recv().await.is_ok());
        assert!(term.output().truncated);
        assert_eq!(term.output().output, "23456abc");
        term.kill();
        assert_eq!(term.output().exit_status.unwrap().exit_code, Some(7));
        let fast = open("printf 'ok'").await.unwrap();
        wait(fast.status.clone()).await;
        assert_eq!(fast.output().output, "ok");
        let mut long = open("sleep 30").await.unwrap();
        long.kill();
        assert_eq!(wait(long.status.clone()).await.signal.as_deref(), Some("9"));
        let released = open("sleep 30").await.unwrap();
        let status = released.status.clone();
        drop(released);
        assert!(wait(status).await.signal.is_some());
        assert!(pool.list().is_empty());
    }
}
