use super::*;
use std::io::{Seek, SeekFrom};
impl SftpSession {
    pub(super) fn stat_no_follow(&mut self, path: &str) -> Result<Option<Attributes>> {
        let id = self.alloc_id();
        let pkt = self.call(
            id,
            &Request::Path {
                id,
                op: PathOp::Lstat,
                path: path.as_bytes(),
            },
        )?;
        match parse(pkt.payload())? {
            Response::Attrs { attrs, .. } => Ok(Some(attrs)),
            Response::Status {
                code: SSH_FX_NO_SUCH_FILE,
                ..
            } => Ok(None),
            _ => bail!("cannot inspect remote path"),
        }
    }
    fn size(&mut self, path: &str) -> Result<Option<u64>> {
        self.stat_no_follow(path)?
            .map(|a| {
                ensure!(
                    a.permissions.is_some_and(|m| m & 0o170000 == 0o100000),
                    "not a regular remote file"
                );
                a.size.context("missing remote file size")
            })
            .transpose()
    }
    fn open_file(&mut self, path: &str, flags: u32) -> Result<Vec<u8>> {
        let id = self.alloc_id();
        let pkt = self.call(
            id,
            &Request::Open {
                id,
                path: path.as_bytes(),
                flags,
                attrs: Attributes {
                    permissions: Some(0o600),
                    ..Default::default()
                },
            },
        )?;
        match parse(pkt.payload())? {
            Response::Handle { handle, .. } => Ok(handle.to_vec()),
            _ => bail!("cannot open remote file"),
        }
    }
    pub(super) fn status<'a>(&mut self, request: impl FnOnce(u32) -> Request<'a>) -> Result<()> {
        let id = self.alloc_id();
        Self::status_ok(&self.call(id, &request(id))?)
    }
    fn read_chunk(&mut self, h: &[u8], offset: u64, remaining: u64) -> Result<Vec<u8>> {
        let id = self.alloc_id();
        let length = remaining.min(CHUNK_LIMIT as u64) as u32;
        let pkt = self.call(
            id,
            &Request::Read {
                id,
                handle: h,
                offset,
                length,
            },
        )?;
        match parse(pkt.payload())? {
            Response::Data { data, .. } if !data.is_empty() && data.len() <= length as usize => {
                Ok(data.into())
            }
            _ => bail!("short or invalid remote read"),
        }
    }
    fn move_file(&mut self, from: &str, to: &str, replace: bool) -> Result<()> {
        self.status(|id| Request::Rename {
            id,
            old: from.as_bytes(),
            new: to.as_bytes(),
            replace,
        })
    }
    fn publish_file(&mut self, stage: &str, target: &str, overwrite: bool) -> Result<()> {
        // Standard v3 rename is no-clobber. Use the replacing extension only with permission.
        if !overwrite || self.caps.posix_rename {
            return self.move_file(stage, target, overwrite);
        }
        if self.size(target)?.is_none() {
            return self.move_file(stage, target, false);
        }
        // Without the extension keep the old object until publication succeeds.
        let backup = format!("{stage}.backup-{}", Uuid::new_v4());
        self.move_file(target, &backup, false)?;
        if let Err(error) = self.move_file(stage, target, false) {
            self.move_file(&backup, target, false)
                .with_context(|| format!("recover old file from {backup}"))?;
            return Err(error);
        }
        self.status(|id| Request::Path {
            id,
            op: PathOp::Remove,
            path: backup.as_bytes(),
        })
    }
}
impl SftpTransferService {
    /// Stable across restarts; the name is not proof of matching contents.
    pub fn upload_stage(remote: &str) -> String {
        let parent = remote.rsplit_once('/').map_or(".", |(p, _)| p);
        format!("{parent}/.negiko-part-{:x}", Sha256::digest(remote))
    }
}
impl Worker {
    pub(super) fn upload(
        &mut self,
        s: &mut SftpSession,
        dir: &Dir,
        name: &Path,
        remote: &str,
        job: &Job,
    ) -> Result<()> {
        ensure!(
            dir.symlink_metadata(name)?.is_file(),
            "not a regular local file"
        );
        let mut file = dir.open(name)?;
        let before = file.metadata()?;
        ensure!(before.is_file(), "not a regular file");
        let total = before.len();
        self.info.total_bytes = total;
        ensure!(
            s.size(remote)?.is_none() || job.overwrite,
            "destination exists"
        );
        let mut stage = SftpTransferService::upload_stage(remote);
        let existing = s.size(&stage)?;
        let prefix = if job.resume { existing.unwrap_or(0) } else { 0 };
        ensure!(prefix <= total, "invalid staging length");
        if existing.is_some() && !job.resume {
            // Starting over must not unlink someone else's recoverable partial.
            stage.push_str(&format!("-{}", self.info.transfer_id));
        }
        let flags = if existing.is_some() && job.resume {
            SSH_FXF_READ | SSH_FXF_WRITE
        } else {
            SSH_FXF_WRITE | SSH_FXF_CREAT | SSH_FXF_EXCL
        };
        let handle = s.open_file(&stage, flags)?;
        let mut offset = 0;
        let mut buf = vec![0; CHUNK_LIMIT];
        while offset < prefix {
            self.progress(offset)?;
            let data = s.read_chunk(&handle, offset, prefix - offset)?;
            file.read_exact(&mut buf[..data.len()])?;
            ensure!(
                data == buf[..data.len()],
                "staged prefix does not match source"
            );
            offset += data.len() as u64;
        }
        file.seek(SeekFrom::Start(prefix))?;
        self.info.resumed_from = prefix;
        self.progress(prefix)?;
        while offset < total {
            let n = (total - offset).min(CHUNK_LIMIT as u64) as usize;
            file.read_exact(&mut buf[..n])?;
            s.status(|id| Request::Write {
                id,
                handle: &handle,
                offset,
                data: &buf[..n],
            })?;
            offset += n as u64;
            self.progress(offset)?;
        }
        if s.caps.fsync {
            s.status(|id| Request::Fsync {
                id,
                handle: &handle,
            })?;
        }
        s.status(|id| Request::Handle {
            id,
            op: HandleOp::Close,
            handle: &handle,
        })?;
        let after = file.metadata()?;
        ensure!(
            after.len() == total
                && before.modified()? == after.modified()?
                && s.size(&stage)? == Some(total),
            "file changed during upload"
        );
        self.commit()?;
        s.publish_file(&stage, remote, job.overwrite)
    }
    pub(super) fn download(
        &mut self,
        s: &mut SftpSession,
        dir: &Dir,
        name: &Path,
        remote: &str,
        overwrite: bool,
    ) -> Result<()> {
        if dir.try_exists(name)? {
            ensure!(
                overwrite && dir.symlink_metadata(name)?.is_file(),
                "destination exists or is not a file"
            );
        }
        let before = s.stat_no_follow(remote)?.context("remote source missing")?;
        ensure!(
            before.permissions.is_some_and(|m| m & 0o170000 == 0o100000),
            "not a regular remote file"
        );
        let total = before.size.context("missing size")?;
        self.info.total_bytes = total;
        let handle = s.open_file(remote, SSH_FXF_READ)?;
        let stage = format!(".negiko-dl-{}.part", self.info.transfer_id);
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use cap_std::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = dir.open_with(&stage, &options)?;
        let mut offset = 0;
        self.progress(0)?;
        while offset < total {
            let data = s.read_chunk(&handle, offset, total - offset)?;
            file.write_all(&data)?;
            offset += data.len() as u64;
            self.progress(offset)?;
        }
        s.status(|id| Request::Handle {
            id,
            op: HandleOp::Close,
            handle: &handle,
        })?;
        let after = s
            .stat_no_follow(remote)?
            .context("remote source disappeared")?;
        ensure!(
            after.size == before.size && after.times.map(|t| t.1) == before.times.map(|t| t.1),
            "remote file changed"
        );
        file.sync_all()?;
        drop(file);
        self.commit()?;
        if overwrite {
            dir.rename(&stage, dir, name)?
        } else {
            dir.hard_link(&stage, dir, name)?;
            dir.remove_file(stage)?
        }
        Ok(())
    }
}
