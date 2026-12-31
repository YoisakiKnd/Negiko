//! No worker is allocated for an idle queue. Admission, cancellation and the
//! transition to publication are serialized under the same short-lived lock.
use super::*;
use crate::{Bus, NodeHandle, Origin, askpass, sandbox};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
use negiko_protocol::{
    ControlOp as Op, SftpDirection as Direction, SftpTransfer as Transfer,
    SftpTransferStatus as Status,
};
use negiko_term::resources::Lease;
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
};
mod scope;
mod stream;

const ACTIVE: usize = 2;
const WAITING: usize = 64;
const HISTORY: usize = 32;
struct Job {
    profile: SshHostProfile,
    root: PathBuf,
    auth: Option<askpass::Channel>,
    resume: bool,
    overwrite: bool,
}
struct Entry {
    transfer: Transfer,
    job: Option<Job>,
    origin: Origin,
    cancel: CancellationToken,
    publishing: bool,
    bus: Bus,
    _lease: Lease,
}
impl Entry {
    fn publish(&self) {
        self.bus.emit(
            "",
            Op::SftpTransferUpdated {
                transfer: self.transfer.clone(),
            },
        );
    }
    fn active(&self) -> bool {
        matches!(self.transfer.status, Status::Queued | Status::Running)
    }
}
#[derive(Clone)]
pub struct SftpTransferService {
    pool: Arc<Budget>,
    entries: Arc<Mutex<VecDeque<Entry>>>,
}
impl SftpTransferService {
    // Retain the most recent completions, not the most recent enqueues.
    fn trim_history(q: &mut VecDeque<Entry>) {
        while q.iter().filter(|e| !e.active()).count() > HISTORY {
            let index = q.iter().position(|e| !e.active()).unwrap();
            q.remove(index);
        }
    }
    pub fn new() -> Result<Self> {
        Ok(Self {
            pool: Budget::root(SFTP_BUDGET_BYTES, 0).map_err(|_| anyhow!("SFTP budget"))?,
            entries: Default::default(),
        })
    }
    pub(crate) fn shutdown(&self) {
        let mut q = self.entries.lock().unwrap();
        q.retain(|e| {
            if !e.publishing {
                e.cancel.cancel()
            }
            e.job.is_none()
        });
    }
    pub(crate) fn cancel_shared(&self) {
        let mut q = self.entries.lock().unwrap();
        for entry in q
            .iter_mut()
            .filter(|e| e.origin == Origin::Hub && e.active() && !e.publishing)
        {
            entry.cancel.cancel();
            if entry.job.take().is_some() {
                entry.transfer.status = Status::Cancelled;
            }
        }
        Self::trim_history(&mut q);
    }
    fn enqueue(&self, origin: Origin, bus: Bus, transfer: Transfer, job: Job) -> Result<Op> {
        let mut q = self.entries.lock().unwrap();
        ensure!(
            q.iter().filter(|e| e.active()).count() < ACTIVE + WAITING,
            "SFTP queue full"
        );
        ensure!(
            !q.iter().any(|e| e.active()
                && e.transfer.direction == transfer.direction
                && match transfer.direction {
                    Direction::Upload =>
                        e.transfer.ssh_host_id == transfer.ssh_host_id
                            && e.transfer.remote_path == transfer.remote_path,
                    Direction::Download => e.transfer.local_path == transfer.local_path,
                }),
            "SFTP destination busy"
        );
        let bytes = 4096
            + 2 * (transfer.local_path.len()
                + transfer.remote_path.len()
                + job.root.as_os_str().len()
                + serde_json::to_vec(&job.profile)?.len());
        let lease = self
            .pool
            .lease(Kind::Sftp, bytes)
            .map_err(|_| anyhow!("SFTP queue memory limit"))?;
        q.push_back(Entry {
            transfer: transfer.clone(),
            job: Some(job),
            origin,
            bus,
            cancel: CancellationToken::new(),
            publishing: false,
            _lease: lease,
        });
        drop(q);
        self.schedule();
        Ok(Op::SftpTransferQueued { transfer })
    }
    fn schedule(&self) {
        let mut q = self.entries.lock().unwrap();
        let running = q
            .iter()
            .filter(|e| e.transfer.status == Status::Running)
            .count();
        for e in q
            .iter_mut()
            .filter(|e| e.job.is_some())
            .take(ACTIVE - running)
        {
            let mut job = e.job.take().unwrap();
            e.transfer.status = Status::Running;
            let mut worker = Worker {
                service: self.clone(),
                info: e.transfer.clone(),
                cancel: e.cancel.clone(),
                last: None,
            };
            tokio::task::spawn_blocking(move || {
                let result = worker.run(&mut job);
                worker.finish(result);
            });
        }
    }
    fn state(&self, origin: Origin, cancel: Option<Uuid>) -> Result<Op> {
        let mut q = self.entries.lock().unwrap();
        if let Some(id) = cancel {
            let index = q
                .iter()
                .position(|e| {
                    e.transfer.transfer_id == id && (origin == Origin::Local || origin == e.origin)
                })
                .context("unknown transfer")?;
            let e = &mut q[index];
            ensure!(!e.publishing, "transfer already publishing");
            e.cancel.cancel();
            if e.job.take().is_some() {
                e.transfer.status = Status::Cancelled;
                e.publish();
                let done = q.remove(index).unwrap();
                q.push_back(done);
                Self::trim_history(&mut q);
            }
        }
        Ok(Op::SftpQueueState {
            transfers: q
                .iter()
                .filter(|e| origin == Origin::Local || e.origin == origin)
                .map(|e| e.transfer.clone())
                .collect(),
        })
    }
}
struct Worker {
    service: SftpTransferService,
    info: Transfer,
    cancel: CancellationToken,
    last: Option<Instant>,
}
impl Worker {
    fn progress(&mut self, offset: u64) -> Result<()> {
        ensure!(!self.cancel.is_cancelled(), "cancelled");
        self.info.bytes_transferred = offset;
        if self
            .last
            .is_none_or(|t| t.elapsed() >= Duration::from_millis(100))
        {
            self.last = Some(Instant::now());
            let mut q = self.service.entries.lock().unwrap();
            let entry = q
                .iter_mut()
                .find(|e| e.transfer.transfer_id == self.info.transfer_id)
                .context("transfer gone")?;
            entry.transfer.clone_from(&self.info);
            entry.publish();
        }
        Ok(())
    }
    fn commit(&self) -> Result<()> {
        let mut q = self.service.entries.lock().unwrap();
        ensure!(!self.cancel.is_cancelled(), "cancelled");
        q.iter_mut()
            .find(|e| e.transfer.transfer_id == self.info.transfer_id)
            .context("transfer gone")?
            .publishing = true;
        Ok(())
    }
    fn finish(mut self, result: Result<()>) {
        let mut q = self.service.entries.lock().unwrap();
        if let Some(index) = q
            .iter()
            .position(|e| e.transfer.transfer_id == self.info.transfer_id)
        {
            let mut e = q.remove(index).unwrap();
            self.info.status = if self.cancel.is_cancelled() {
                Status::Cancelled
            } else if let Err(err) = result {
                self.info.error = Some(err.to_string().chars().take(512).collect());
                Status::Failed
            } else {
                Status::Completed
            };
            e.publishing = false;
            e.transfer = self.info;
            e.publish();
            q.push_back(e);
            SftpTransferService::trim_history(&mut q);
        }
        drop(q);
        self.service.schedule();
    }
    fn run(&mut self, job: &mut Job) -> Result<()> {
        ensure!(!self.cancel.is_cancelled(), "cancelled");
        let _work = self
            .service
            .pool
            .lease(Kind::Sftp, CHUNK_LIMIT * 3 + PATH_LIMIT * 4)
            .map_err(|_| anyhow!("SFTP worker memory limit"))?;
        let dir = Dir::open_ambient_dir(&job.root, ambient_authority())?;
        let path = sandbox::relative(&job.root, &self.info.local_path)?.to_path_buf();
        sandbox::check_path(&dir, &path)?;
        let parent = path.parent().context("invalid local path")?;
        let folder = if parent.as_os_str().is_empty() {
            dir
        } else {
            dir.open_dir(parent)?
        };
        let name = Path::new(path.file_name().context("missing filename")?);
        let mut session = SftpSession::open_session(
            &job.profile,
            job.auth.take(),
            self.service.pool.clone(),
            self.cancel.clone(),
        )?;
        let remote = normalize_remote_path(&mut session, &self.info.remote_path)?;
        match self.info.direction {
            Direction::Upload => self.upload(&mut session, &folder, name, &remote, job),
            Direction::Download => {
                self.download(&mut session, &folder, name, &remote, job.overwrite)
            }
        }
    }
}
impl NodeHandle {
    pub(crate) async fn transfer_op(&self, origin: Origin, op: Op) -> Result<Op> {
        let service = &self.0.transfers;
        match op {
            Op::SftpTransferEnqueue {
                ssh_host_id,
                direction,
                local_path,
                remote_path,
                resume,
                overwrite,
            } => {
                let profile = self.resolve_ssh_host(&ssh_host_id)?;
                validate_path_bytes(remote_path.as_bytes())?;
                validate_path_bytes(local_path.as_bytes())?;
                ensure!(
                    remote_path.trim() == remote_path
                        && !remote_path.ends_with('/')
                        && !remote_path.contains(char::is_control),
                    "invalid remote path"
                );
                let root = self
                    .0
                    .config
                    .allowed_roots
                    .iter()
                    .filter(|r| Path::new(&local_path).starts_with(r))
                    .max_by_key(|r| r.components().count())
                    .context("outside allowed roots")?
                    .clone();
                sandbox::relative(&root, &local_path)?;
                if origin == Origin::Hub {
                    self.confirm_program(
                        &format!(
                            "sftp {direction:?} {}:{remote_path} overwrite={overwrite}",
                            profile.host
                        ),
                        Path::new(&local_path),
                    )
                    .await?;
                    self.authorize(origin)?;
                }
                let transfer = Transfer {
                    transfer_id: Uuid::new_v4(),
                    ssh_host_id,
                    direction,
                    local_path,
                    remote_path,
                    status: Status::Queued,
                    bytes_transferred: 0,
                    total_bytes: 0,
                    resumed_from: 0,
                    error: None,
                };
                service.enqueue(
                    origin,
                    self.0.bus.scoped(origin),
                    transfer,
                    Job {
                        profile,
                        root,
                        auth: askpass::current(),
                        resume,
                        overwrite,
                    },
                )
            }
            Op::SftpQueueQuery => service.state(origin, None),
            Op::SftpTransferCancel { transfer_id } => service.state(origin, Some(transfer_id)),
            Op::SftpScanScope {
                ref ssh_host_id,
                ref path,
            }
            | Op::SftpRemoveTree {
                ref ssh_host_id,
                ref path,
            } => {
                let remove = matches!(op, Op::SftpRemoveTree { .. });
                let profile = self.resolve_ssh_host(ssh_host_id)?;
                if remove && origin == Origin::Hub {
                    self.confirm_program(
                        &format!("sftp recursive delete {}:{path}", profile.host),
                        Path::new(path),
                    )
                    .await?;
                    self.authorize(origin)?;
                }
                let auth = askpass::current();
                let pool = service.pool.clone();
                let path = path.clone();
                tokio::task::spawn_blocking(move || {
                    let mut s =
                        SftpSession::open_session(&profile, auth, pool, CancellationToken::new())?;
                    scope::scan(&mut s, &path, remove)
                })
                .await?
            }
            _ => bail!("unknown SFTP queue operation"),
        }
    }
}
