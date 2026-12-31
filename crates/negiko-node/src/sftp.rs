//! Bounded SFTP v3 wire protocol & client over an OpenSSH `-T -s ... sftp` subsystem.
//! Ported from Congminal's `sftp/wire.rs` + `sftp/client.rs` + `sftp/operations.rs`
//! with a strict 16 MiB `negiko_term::resources::Budget` memory cap.
use crate::ssh;
use anyhow::{Context, Result, anyhow, bail, ensure};
use negiko_protocol::{FsEntry, SshHostProfile};
use negiko_term::resources::{Budget, Kind, Tracked};
use sha2::{Digest, Sha256};
use similar::TextDiff;
use std::{
    io::{Read, Write},
    process::{Command, Stdio},
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};
use uuid::Uuid;
mod transfer;
use std::time::Instant;
use tokio_util::sync::CancellationToken;
pub use transfer::SftpTransferService;

pub const SFTP_BUDGET_BYTES: usize = 16 * 1024 * 1024;
pub const PACKET_LIMIT: usize = 1024 * 1024;
pub const PATH_LIMIT: usize = 16 * 1024;
pub const HANDLE_LIMIT: usize = 256;
pub const CHUNK_LIMIT: usize = 64 * 1024;
const NAME_COUNT_LIMIT: u32 = 8192;
const EXTENSION_LIMIT: usize = 64;
const ATTR_FLAGS: u32 = 1 | 2 | 4 | 8 | 0x8000_0000;
const POSIX_RENAME: &[u8] = b"posix-rename@openssh.com";
const FSYNC: &[u8] = b"fsync@openssh.com";
const MAX_WRITE_BYTES: usize = 2 * 1024 * 1024;
const SFTP_TIMEOUT: Duration = Duration::from_secs(35);

const SSH_FXF_READ: u32 = 0x0000_0001;
const SSH_FXF_WRITE: u32 = 0x0000_0002;
const SSH_FXF_CREAT: u32 = 0x0000_0008;
const SSH_FXF_TRUNC: u32 = 0x0000_0010;
const SSH_FXF_EXCL: u32 = 0x0000_0020;

const SSH_FX_OK: u32 = 0;
const SSH_FX_EOF: u32 = 1;
const SSH_FX_NO_SUCH_FILE: u32 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WireError {
    Budget,
    Allocation,
    Limit,
    Malformed,
    Poisoned,
    Version,
    UnsupportedExtension,
}

impl std::fmt::Display for WireError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "SFTP wire error: {self:?}")
    }
}
impl std::error::Error for WireError {}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Capabilities {
    pub posix_rename: bool,
    pub fsync: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Attributes {
    pub size: Option<u64>,
    pub owner: Option<(u32, u32)>,
    pub permissions: Option<u32>,
    pub times: Option<(u32, u32)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PathOp {
    Lstat,
    OpenDir,
    Remove,
    Rmdir,
    RealPath,
    Stat,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HandleOp {
    Close,
    ReadDir,
}

pub enum Request<'a> {
    Init,
    Path {
        id: u32,
        op: PathOp,
        path: &'a [u8],
    },
    Handle {
        id: u32,
        op: HandleOp,
        handle: &'a [u8],
    },
    Open {
        id: u32,
        path: &'a [u8],
        flags: u32,
        attrs: Attributes,
    },
    Read {
        id: u32,
        handle: &'a [u8],
        offset: u64,
        length: u32,
    },
    Write {
        id: u32,
        handle: &'a [u8],
        offset: u64,
        data: &'a [u8],
    },
    Mkdir {
        id: u32,
        path: &'a [u8],
        attrs: Attributes,
    },
    Rename {
        id: u32,
        old: &'a [u8],
        new: &'a [u8],
        replace: bool,
    },
    Fsync {
        id: u32,
        handle: &'a [u8],
    },
}

fn validate_path_bytes(value: &[u8]) -> Result<(), WireError> {
    if value.is_empty() || value.len() > PATH_LIMIT {
        return Err(WireError::Limit);
    }
    if value.contains(&0) {
        return Err(WireError::Malformed);
    }
    Ok(())
}

fn validate_handle_bytes(value: &[u8]) -> Result<(), WireError> {
    if value.len() > HANDLE_LIMIT {
        Err(WireError::Limit)
    } else {
        Ok(())
    }
}

impl Request<'_> {
    fn validate(&self, caps: Capabilities) -> Result<(), WireError> {
        match self {
            Self::Init => {}
            Self::Path { path, .. } | Self::Mkdir { path, .. } => validate_path_bytes(path)?,
            Self::Handle { handle, .. } => validate_handle_bytes(handle)?,
            Self::Open { path, flags, .. } => {
                validate_path_bytes(path)?;
                if flags & !0x3f != 0 || flags & 3 == 0 {
                    return Err(WireError::Malformed);
                }
            }
            Self::Read {
                handle,
                offset,
                length,
                ..
            } => {
                validate_handle_bytes(handle)?;
                if *length == 0
                    || *length as usize > CHUNK_LIMIT
                    || offset.checked_add(u64::from(*length)).is_none()
                {
                    return Err(WireError::Limit);
                }
            }
            Self::Write {
                handle,
                offset,
                data,
                ..
            } => {
                validate_handle_bytes(handle)?;
                if data.is_empty()
                    || data.len() > CHUNK_LIMIT
                    || offset.checked_add(data.len() as u64).is_none()
                {
                    return Err(WireError::Limit);
                }
            }
            Self::Rename {
                old, new, replace, ..
            } => {
                validate_path_bytes(old)?;
                validate_path_bytes(new)?;
                if *replace && !caps.posix_rename {
                    return Err(WireError::UnsupportedExtension);
                }
            }
            Self::Fsync { handle, .. } => {
                validate_handle_bytes(handle)?;
                if !caps.fsync {
                    return Err(WireError::UnsupportedExtension);
                }
            }
        }
        Ok(())
    }
}

struct Writer<'a> {
    buffer: Option<&'a mut Vec<u8>>,
    length: usize,
}

impl Writer<'_> {
    fn bytes(&mut self, data: &[u8]) -> Result<(), WireError> {
        self.length = self
            .length
            .checked_add(data.len())
            .filter(|&n| n <= PACKET_LIMIT + 4)
            .ok_or(WireError::Limit)?;
        if let Some(buffer) = &mut self.buffer {
            buffer.extend_from_slice(data);
        }
        Ok(())
    }
    fn byte(&mut self, n: u8) -> Result<(), WireError> {
        self.bytes(&[n])
    }
    fn u32(&mut self, n: u32) -> Result<(), WireError> {
        self.bytes(&n.to_be_bytes())
    }
    fn u64(&mut self, n: u64) -> Result<(), WireError> {
        self.bytes(&n.to_be_bytes())
    }
    fn string(&mut self, s: &[u8]) -> Result<(), WireError> {
        self.u32(u32::try_from(s.len()).map_err(|_| WireError::Limit)?)?;
        self.bytes(s)
    }
    fn attrs(&mut self, a: Attributes) -> Result<(), WireError> {
        let flags = u32::from(a.size.is_some())
            | (u32::from(a.owner.is_some()) * 2)
            | (u32::from(a.permissions.is_some()) * 4)
            | (u32::from(a.times.is_some()) * 8);
        self.u32(flags)?;
        if let Some(v) = a.size {
            self.u64(v)?;
        }
        if let Some((u, g)) = a.owner {
            self.u32(u)?;
            self.u32(g)?;
        }
        if let Some(p) = a.permissions {
            self.u32(p)?;
        }
        if let Some((a, m)) = a.times {
            self.u32(a)?;
            self.u32(m)?;
        }
        Ok(())
    }
    fn body(&mut self, request: &Request<'_>) -> Result<(), WireError> {
        match request {
            Request::Init => {
                self.byte(1)?;
                self.u32(3)?;
            }
            Request::Path { id, op, path } => {
                self.byte(match op {
                    PathOp::Lstat => 7,
                    PathOp::OpenDir => 11,
                    PathOp::Remove => 13,
                    PathOp::Rmdir => 15,
                    PathOp::RealPath => 16,
                    PathOp::Stat => 17,
                })?;
                self.u32(*id)?;
                self.string(path)?;
            }
            Request::Handle { id, op, handle } => {
                self.byte(match op {
                    HandleOp::Close => 4,
                    HandleOp::ReadDir => 12,
                })?;
                self.u32(*id)?;
                self.string(handle)?;
            }
            Request::Open {
                id,
                path,
                flags,
                attrs,
            } => {
                self.byte(3)?;
                self.u32(*id)?;
                self.string(path)?;
                self.u32(*flags)?;
                self.attrs(*attrs)?;
            }
            Request::Read {
                id,
                handle,
                offset,
                length,
            } => {
                self.byte(5)?;
                self.u32(*id)?;
                self.string(handle)?;
                self.u64(*offset)?;
                self.u32(*length)?;
            }
            Request::Write {
                id,
                handle,
                offset,
                data,
            } => {
                self.byte(6)?;
                self.u32(*id)?;
                self.string(handle)?;
                self.u64(*offset)?;
                self.string(data)?;
            }
            Request::Mkdir { id, path, attrs } => {
                self.byte(14)?;
                self.u32(*id)?;
                self.string(path)?;
                self.attrs(*attrs)?;
            }
            Request::Rename {
                id,
                old,
                new,
                replace,
            } => {
                self.byte(if *replace { 200 } else { 18 })?;
                self.u32(*id)?;
                if *replace {
                    self.string(POSIX_RENAME)?;
                }
                self.string(old)?;
                self.string(new)?;
            }
            Request::Fsync { id, handle } => {
                self.byte(200)?;
                self.u32(*id)?;
                self.string(FSYNC)?;
                self.string(handle)?;
            }
        }
        Ok(())
    }
}

pub fn encode(
    request: &Request<'_>,
    caps: Capabilities,
    pool: &Arc<Budget>,
) -> Result<Tracked<Vec<u8>>, WireError> {
    request.validate(caps)?;
    let mut count = Writer {
        buffer: None,
        length: 0,
    };
    count.body(request)?;
    let length = count.length;
    let memory = pool
        .lease(Kind::Sftp, length + 4)
        .map_err(|_| WireError::Budget)?;
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(length + 4)
        .map_err(|_| WireError::Allocation)?;
    let mut writer = Writer {
        buffer: Some(&mut bytes),
        length: 0,
    };
    writer.u32(length as u32)?;
    writer.body(request)?;
    Ok(Tracked::new(bytes, memory))
}

pub struct Packet(Tracked<Vec<u8>>);
impl Packet {
    pub fn payload(&self) -> &[u8] {
        &self.0.data
    }
}

pub struct Decoder {
    pool: Arc<Budget>,
    header: [u8; 4],
    have: usize,
    expected: usize,
    frame: Option<Tracked<Vec<u8>>>,
    failed: bool,
}

impl Decoder {
    pub fn new(pool: Arc<Budget>) -> Self {
        Self {
            pool,
            header: [0; 4],
            have: 0,
            expected: 0,
            frame: None,
            failed: false,
        }
    }
    pub fn abort(&mut self) {
        self.frame = None;
        self.have = 0;
        self.expected = 0;
        self.failed = true;
    }
    pub fn push(&mut self, input: &[u8]) -> Result<(usize, Option<Packet>), WireError> {
        if self.failed {
            return Err(WireError::Poisoned);
        }
        let result = self.accept(input);
        if result.is_err() {
            self.abort();
        }
        result
    }
    fn accept(&mut self, input: &[u8]) -> Result<(usize, Option<Packet>), WireError> {
        let mut used = 0;
        while used < input.len() {
            if self.have < 4 {
                let n = (4 - self.have).min(input.len() - used);
                self.header[self.have..self.have + n].copy_from_slice(&input[used..used + n]);
                self.have += n;
                used += n;
                if self.have < 4 {
                    break;
                }
                self.expected = u32::from_be_bytes(self.header) as usize;
                if !(5..=PACKET_LIMIT).contains(&self.expected) {
                    return Err(WireError::Limit);
                }
                let memory = self
                    .pool
                    .lease(Kind::Sftp, self.expected)
                    .map_err(|_| WireError::Budget)?;
                let mut data = Vec::new();
                data.try_reserve_exact(self.expected)
                    .map_err(|_| WireError::Allocation)?;
                self.frame = Some(Tracked::new(data, memory));
            }
            let frame = self.frame.as_mut().unwrap();
            let n = (self.expected - frame.len()).min(input.len() - used);
            frame.data.extend_from_slice(&input[used..used + n]);
            used += n;
            if frame.len() == self.expected {
                self.have = 0;
                self.expected = 0;
                return Ok((used, Some(Packet(self.frame.take().unwrap()))));
            }
        }
        Ok((used, None))
    }
}

#[derive(Clone)]
struct Reader<'a> {
    data: &'a [u8],
    position: usize,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, position: 0 }
    }
    fn take(&mut self, n: usize) -> Result<&'a [u8], WireError> {
        let end = self
            .position
            .checked_add(n)
            .filter(|&end| end <= self.data.len())
            .ok_or(WireError::Malformed)?;
        let value = &self.data[self.position..end];
        self.position = end;
        Ok(value)
    }
    fn byte(&mut self) -> Result<u8, WireError> {
        Ok(self.take(1)?[0])
    }
    fn u32(&mut self) -> Result<u32, WireError> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> Result<u64, WireError> {
        Ok(u64::from_be_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn string(&mut self, limit: usize) -> Result<&'a [u8], WireError> {
        let n = self.u32()? as usize;
        if n > limit {
            return Err(WireError::Limit);
        }
        self.take(n)
    }
    fn finish(&self) -> Result<(), WireError> {
        if self.position == self.data.len() {
            Ok(())
        } else {
            Err(WireError::Malformed)
        }
    }
    fn attrs(&mut self) -> Result<Attributes, WireError> {
        let flags = self.u32()?;
        if flags & !ATTR_FLAGS != 0 {
            return Err(WireError::Malformed);
        }
        let size = if flags & 1 != 0 {
            Some(self.u64()?)
        } else {
            None
        };
        let owner = if flags & 2 != 0 {
            Some((self.u32()?, self.u32()?))
        } else {
            None
        };
        let permissions = if flags & 4 != 0 {
            Some(self.u32()?)
        } else {
            None
        };
        let times = if flags & 8 != 0 {
            Some((self.u32()?, self.u32()?))
        } else {
            None
        };
        if flags & 0x8000_0000 != 0 {
            let n = self.u32()?;
            if n as usize > EXTENSION_LIMIT {
                return Err(WireError::Limit);
            }
            for _ in 0..n {
                self.string(PACKET_LIMIT)?;
                self.string(PACKET_LIMIT)?;
            }
        }
        Ok(Attributes {
            size,
            owner,
            permissions,
            times,
        })
    }
}

pub struct Name<'a> {
    pub filename: &'a [u8],
    pub attrs: Attributes,
}

pub struct Names<'a> {
    data: &'a [u8],
    count: u32,
}

impl<'a> Names<'a> {
    pub fn len(&self) -> usize {
        self.count as usize
    }
    pub fn is_empty(&self) -> bool {
        self.count == 0
    }
    pub fn iter(&self) -> NameIter<'a> {
        NameIter {
            reader: Reader::new(self.data),
            left: self.count,
        }
    }
}

pub struct NameIter<'a> {
    reader: Reader<'a>,
    left: u32,
}

impl<'a> Iterator for NameIter<'a> {
    type Item = Result<Name<'a>, WireError>;
    fn next(&mut self) -> Option<Self::Item> {
        if self.left == 0 {
            return None;
        }
        self.left -= 1;
        Some((|| {
            let filename = self.reader.string(PATH_LIMIT)?;
            self.reader.string(PACKET_LIMIT)?; // longname ignored structurally
            let attrs = self.reader.attrs()?;
            Ok(Name { filename, attrs })
        })())
    }
}

pub enum Response<'a> {
    Version(Capabilities),
    Status {
        id: u32,
        code: u32,
        message: &'a [u8],
    },
    Handle {
        id: u32,
        handle: &'a [u8],
    },
    Data {
        id: u32,
        data: &'a [u8],
    },
    Names {
        id: u32,
        names: Names<'a>,
    },
    Attrs {
        id: u32,
        attrs: Attributes,
    },
    Extended {
        id: u32,
    },
}

pub fn parse(data: &[u8]) -> Result<Response<'_>, WireError> {
    if data.len() > PACKET_LIMIT {
        return Err(WireError::Limit);
    }
    let mut r = Reader::new(data);
    let kind = r.byte()?;
    let id = r.u32()?;
    let response = match kind {
        2 => {
            if id != 3 {
                return Err(WireError::Version);
            }
            let mut caps = Capabilities::default();
            let mut count = 0;
            while r.position < r.data.len() {
                count += 1;
                if count > EXTENSION_LIMIT {
                    return Err(WireError::Limit);
                }
                let name = r.string(1024)?;
                let value = r.string(PACKET_LIMIT)?;
                if name == POSIX_RENAME && value == b"1" {
                    caps.posix_rename = true;
                }
                if name == FSYNC && value == b"1" {
                    caps.fsync = true;
                }
            }
            Response::Version(caps)
        }
        101 => {
            let code = r.u32()?;
            let message = r.string(PACKET_LIMIT)?;
            let _language = r.string(1024)?;
            Response::Status { id, code, message }
        }
        102 => Response::Handle {
            id,
            handle: r.string(HANDLE_LIMIT)?,
        },
        103 => Response::Data {
            id,
            data: r.string(PACKET_LIMIT)?,
        },
        104 => {
            let count = r.u32()?;
            if count > NAME_COUNT_LIMIT || count as usize > (data.len() - r.position) / 12 {
                return Err(WireError::Limit);
            }
            let names = Names {
                data: &r.data[r.position..],
                count,
            };
            let mut check = names.iter();
            for entry in check.by_ref() {
                entry?;
            }
            check.reader.finish()?;
            r.position = r.data.len();
            Response::Names { id, names }
        }
        105 => Response::Attrs {
            id,
            attrs: r.attrs()?,
        },
        201 => {
            r.position = r.data.len();
            Response::Extended { id }
        }
        _ => return Err(WireError::Malformed),
    };
    r.finish()?;
    Ok(response)
}

/// Framed SFTP v3 session backed by a spawned subsystem subprocess with a bounded timeout watchdog.
struct SftpSession {
    stdin: Option<std::process::ChildStdin>,
    stdout: std::process::ChildStdout,
    decoder: Decoder,
    pool: Arc<Budget>,
    caps: Capabilities,
    next_id: u32,
    buf: [u8; 8192],
    start: usize,
    end: usize,
    done: Arc<(Mutex<Option<Instant>>, Condvar)>,
    watchdog: Option<std::thread::JoinHandle<()>>,
}

impl SftpSession {
    fn connect(profile: &SshHostProfile, auth: Option<crate::askpass::Channel>) -> Result<Self> {
        let pool = Budget::root(SFTP_BUDGET_BYTES, 0).map_err(|_| anyhow!("SFTP budget"))?;
        Self::open_session(profile, auth, pool, CancellationToken::new())
    }
    fn open_session(
        profile: &SshHostProfile,
        auth: Option<crate::askpass::Channel>,
        pool: Arc<Budget>,
        cancel: CancellationToken,
    ) -> Result<Self> {
        let (program, mut args) = ssh::sftp_subsystem_command(profile)?;
        let mut command = Command::new(&program);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let _auth = crate::askpass::install(&mut command, &mut args, &profile.id, auth)?;
        let mut child = command
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .with_context(|| format!("failed to start SFTP subsystem via {program}"))?;
        let stdin = child.stdin.take().context("missing SFTP stdin")?;
        let stdout = child.stdout.take().context("missing SFTP stdout")?;
        let done = Arc::new((Mutex::new(Some(Instant::now())), Condvar::new()));
        let done_watch = done.clone();
        let watchdog = std::thread::spawn(move || {
            let (lock, cvar) = &*done_watch;
            let mut guard = lock.lock().unwrap();
            while guard.is_some_and(|t| t.elapsed() < SFTP_TIMEOUT) && !cancel.is_cancelled() {
                guard = cvar
                    .wait_timeout(guard, Duration::from_millis(100))
                    .unwrap()
                    .0;
            }
            drop(guard);
            #[cfg(unix)]
            if let Some(pid) = rustix::process::Pid::from_raw(child.id() as i32) {
                let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::KILL);
            }
            let _ = child.kill();
            let _ = child.wait();
        });
        let mut session = Self {
            stdin: Some(stdin),
            stdout,
            decoder: Decoder::new(pool.clone()),
            pool,
            caps: Capabilities::default(),
            next_id: 1,
            buf: [0; 8192],
            start: 0,
            end: 0,
            done,
            watchdog: Some(watchdog),
        };
        session.send(&Request::Init)?;
        let packet = session.recv_packet()?;
        match parse(packet.payload())? {
            Response::Version(caps) => session.caps = caps,
            _ => bail!("unexpected SFTP handshake reply"),
        }
        Ok(session)
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        id
    }

    fn send(&mut self, request: &Request<'_>) -> Result<()> {
        *self.done.0.lock().unwrap() = Some(Instant::now());
        let encoded = encode(request, self.caps, &self.pool)?;
        let stdin = self.stdin.as_mut().context("SFTP stdin closed")?;
        stdin.write_all(&encoded)?;
        stdin.flush()?;
        Ok(())
    }

    fn recv_packet(&mut self) -> Result<Packet> {
        loop {
            if self.start < self.end {
                let (used, packet) = self.decoder.push(&self.buf[self.start..self.end])?;
                self.start += used;
                if let Some(packet) = packet {
                    return Ok(packet);
                }
            }
            self.start = 0;
            self.end = loop {
                match self.stdout.read(&mut self.buf) {
                    Ok(0) => bail!("SFTP connection closed unexpectedly"),
                    Ok(n) => break n,
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(e) => return Err(e.into()),
                }
            };
        }
    }

    fn call(&mut self, expected_id: u32, request: &Request<'_>) -> Result<Packet> {
        self.send(request)?;
        let packet = self.recv_packet()?;
        let parsed = parse(packet.payload())?;
        let actual = match parsed {
            Response::Status { id, .. }
            | Response::Handle { id, .. }
            | Response::Data { id, .. }
            | Response::Names { id, .. }
            | Response::Attrs { id, .. }
            | Response::Extended { id } => id,
            Response::Version(_) => bail!("unexpected SFTP version packet"),
        };
        ensure!(actual == expected_id, "mismatched SFTP response ID");
        Ok(packet)
    }

    fn realpath(&mut self, path: &str) -> Result<String> {
        let req_path = if path.trim().is_empty() || path.trim() == "~" {
            "."
        } else {
            path.trim()
        };
        let id = self.alloc_id();
        let pkt = self.call(
            id,
            &Request::Path {
                id,
                op: PathOp::RealPath,
                path: req_path.as_bytes(),
            },
        )?;
        match parse(pkt.payload())? {
            Response::Names { names, .. } if !names.is_empty() => {
                let first = names
                    .iter()
                    .next()
                    .transpose()?
                    .context("empty SFTP realpath")?;
                Ok(String::from_utf8_lossy(first.filename).into_owned())
            }
            Response::Status { code, message, .. } => {
                bail!(
                    "SFTP realpath failed (code {code}): {}",
                    String::from_utf8_lossy(message)
                )
            }
            _ => bail!("unexpected SFTP realpath response"),
        }
    }

    fn close_handle(&mut self, handle: &[u8]) {
        let id = self.alloc_id();
        let _ = self.call(
            id,
            &Request::Handle {
                id,
                op: HandleOp::Close,
                handle,
            },
        );
    }

    fn status_ok(pkt: &Packet) -> Result<()> {
        match parse(pkt.payload())? {
            Response::Status {
                code: SSH_FX_OK, ..
            } => Ok(()),
            Response::Status { code, message, .. } => {
                bail!("SFTP error {code}: {}", String::from_utf8_lossy(message))
            }
            _ => bail!("expected SFTP status response"),
        }
    }
}

impl Drop for SftpSession {
    fn drop(&mut self) {
        self.stdin = None;
        let (lock, cvar) = &*self.done;
        *lock.lock().unwrap() = None;
        cvar.notify_all();
        if let Some(watchdog) = self.watchdog.take() {
            let _ = watchdog.join();
        }
        self.decoder.abort();
    }
}

fn normalize_remote_path(session: &mut SftpSession, path: &str) -> Result<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == "~" {
        return session.realpath(".");
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        let home = session.realpath(".")?;
        return Ok(format!("{}/{}", home.trim_end_matches('/'), rest));
    }
    Ok(trimmed.to_owned())
}

fn is_dir_attrs(attrs: Attributes) -> bool {
    attrs
        .permissions
        .is_some_and(|mode| (mode & 0o170000) == 0o040000)
}

fn is_symlink_attrs(attrs: Attributes) -> bool {
    attrs
        .permissions
        .is_some_and(|mode| (mode & 0o170000) == 0o120000)
}

pub async fn list_dir(profile: SshHostProfile, path: String) -> Result<(String, Vec<FsEntry>)> {
    let auth = crate::askpass::current();
    tokio::task::spawn_blocking(move || {
        let mut session = SftpSession::connect(&profile, auth)?;
        let resolved = if path.starts_with('/') {
            path
        } else {
            let normalized = normalize_remote_path(&mut session, &path)?;
            session.realpath(&normalized)?
        };
        let id = session.alloc_id();
        let opened = session.call(
            id,
            &Request::Path {
                id,
                op: PathOp::OpenDir,
                path: resolved.as_bytes(),
            },
        )?;
        let handle = match parse(opened.payload())? {
            Response::Handle { handle, .. } => handle.to_vec(),
            Response::Status { code, message, .. } => {
                bail!(
                    "SFTP opendir failed (code {code}): {}",
                    String::from_utf8_lossy(message)
                )
            }
            _ => bail!("unexpected SFTP opendir response"),
        };
        let mut entries = Vec::new();
        loop {
            let id = session.alloc_id();
            let page = session.call(
                id,
                &Request::Handle {
                    id,
                    op: HandleOp::ReadDir,
                    handle: &handle,
                },
            )?;
            match parse(page.payload())? {
                Response::Names { names, .. } => {
                    for entry in names.iter() {
                        let entry = entry?;
                        let name = String::from_utf8_lossy(entry.filename).into_owned();
                        if name == "." || name == ".." {
                            continue;
                        }
                        let mut is_dir = is_dir_attrs(entry.attrs);
                        let mut size_bytes = if is_dir { None } else { entry.attrs.size };
                        if is_symlink_attrs(entry.attrs) {
                            let child_path = format!("{}/{}", resolved.trim_end_matches('/'), name);
                            let sid = session.alloc_id();
                            if let Ok(st) = session.call(
                                sid,
                                &Request::Path {
                                    id: sid,
                                    op: PathOp::Stat,
                                    path: child_path.as_bytes(),
                                },
                            ) && let Ok(Response::Attrs { attrs, .. }) = parse(st.payload())
                            {
                                is_dir = is_dir_attrs(attrs);
                                size_bytes = if is_dir { None } else { attrs.size };
                            }
                        }
                        entries.push(FsEntry {
                            name,
                            is_dir,
                            size_bytes,
                        });
                        if entries.len() >= 2000 {
                            break;
                        }
                    }
                    if entries.len() >= 2000 {
                        break;
                    }
                }
                Response::Status {
                    code: SSH_FX_EOF, ..
                } => break,
                Response::Status { code, message, .. } => {
                    session.close_handle(&handle);
                    bail!(
                        "SFTP readdir failed (code {code}): {}",
                        String::from_utf8_lossy(message)
                    );
                }
                _ => {
                    session.close_handle(&handle);
                    bail!("unexpected SFTP readdir response");
                }
            }
        }
        session.close_handle(&handle);
        entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.cmp(&b.name)));
        Ok((resolved, entries))
    })
    .await?
}

fn read_file_sync(
    session: &mut SftpSession,
    path: &str,
    max_bytes: Option<u64>,
) -> Result<(String, bool)> {
    let resolved = normalize_remote_path(session, path)?;
    let limit = max_bytes.unwrap_or(65536).min(1024 * 1024) as usize;
    let id = session.alloc_id();
    let opened = session.call(
        id,
        &Request::Open {
            id,
            path: resolved.as_bytes(),
            flags: SSH_FXF_READ,
            attrs: Attributes::default(),
        },
    )?;
    let handle = match parse(opened.payload())? {
        Response::Handle { handle, .. } => handle.to_vec(),
        Response::Status { code, message, .. } => {
            bail!(
                "SFTP open failed (code {code}): {}",
                String::from_utf8_lossy(message)
            )
        }
        _ => bail!("unexpected SFTP open response"),
    };

    let mut data = Vec::new();
    let mut offset = 0u64;
    let mut truncated = false;
    while data.len() <= limit {
        let want = (limit + 1 - data.len()).min(CHUNK_LIMIT) as u32;
        let id = session.alloc_id();
        let pkt = session.call(
            id,
            &Request::Read {
                id,
                handle: &handle,
                offset,
                length: want,
            },
        )?;
        match parse(pkt.payload())? {
            Response::Data { data: chunk, .. } => {
                if chunk.is_empty() {
                    break;
                }
                data.extend_from_slice(chunk);
                offset = offset.saturating_add(chunk.len() as u64);
                if data.len() > limit {
                    truncated = true;
                    data.truncate(limit);
                    break;
                }
            }
            Response::Status {
                code: SSH_FX_EOF, ..
            } => break,
            Response::Status { code, message, .. } => {
                session.close_handle(&handle);
                bail!(
                    "SFTP read failed (code {code}): {}",
                    String::from_utf8_lossy(message)
                );
            }
            _ => {
                session.close_handle(&handle);
                bail!("unexpected SFTP read response");
            }
        }
    }
    session.close_handle(&handle);

    if let Err(err) = std::str::from_utf8(&data)
        && truncated
        && err.error_len().is_none()
    {
        data.truncate(err.valid_up_to());
    }
    let content = String::from_utf8(data).context("remote file is not valid UTF-8")?;
    Ok((content, truncated))
}

pub async fn read_file(
    profile: SshHostProfile,
    path: String,
    max_bytes: Option<u64>,
) -> Result<(String, bool)> {
    let auth = crate::askpass::current();
    tokio::task::spawn_blocking(move || {
        let mut session = SftpSession::connect(&profile, auth)?;
        read_file_sync(&mut session, &path, max_bytes)
    })
    .await?
}

pub async fn diff_preview(
    profile: SshHostProfile,
    path: String,
    content: String,
) -> Result<(String, String)> {
    ensure!(content.len() <= MAX_WRITE_BYTES, "file exceeds 2 MiB limit");
    let auth = crate::askpass::current();
    tokio::task::spawn_blocking(move || {
        let mut session = SftpSession::connect(&profile, auth)?;
        let resolved = normalize_remote_path(&mut session, &path)?;
        let existing = match read_file_sync(&mut session, &resolved, Some(MAX_WRITE_BYTES as u64)) {
            Ok((text, truncated)) => {
                ensure!(!truncated, "existing remote file exceeds 2 MiB limit");
                text
            }
            Err(err)
                if err
                    .to_string()
                    .contains(&format!("code {SSH_FX_NO_SUCH_FILE}")) =>
            {
                String::new()
            }
            Err(err) => return Err(err),
        };
        let revision = format!("{:x}", Sha256::digest(existing.as_bytes()));
        let unified_diff = TextDiff::from_lines(&existing, &content)
            .unified_diff()
            .header(&format!("a/{path}"), &format!("b/{path}"))
            .to_string();
        Ok((revision, unified_diff))
    })
    .await?
}

pub async fn write_file_atomic(
    profile: SshHostProfile,
    path: String,
    content: String,
) -> Result<String> {
    ensure!(content.len() <= MAX_WRITE_BYTES, "file exceeds 2 MiB limit");
    let auth = crate::askpass::current();
    tokio::task::spawn_blocking(move || {
        let mut session = SftpSession::connect(&profile, auth)?;
        let resolved = normalize_remote_path(&mut session, &path)?;
        let (dir, name) = match resolved.rsplit_once('/') {
            Some((d, n)) => (d, n),
            None => (".", resolved.as_str()),
        };
        ensure!(
            !name.is_empty() && name != "." && name != "..",
            "invalid file path"
        );
        let tmp_path = if dir.is_empty() {
            format!("/.negiko-tmp-{}", Uuid::new_v4())
        } else {
            format!("{dir}/.negiko-tmp-{}", Uuid::new_v4())
        };

        let open_id = session.alloc_id();
        let opened = session.call(
            open_id,
            &Request::Open {
                id: open_id,
                path: tmp_path.as_bytes(),
                flags: SSH_FXF_WRITE | SSH_FXF_CREAT | SSH_FXF_TRUNC | SSH_FXF_EXCL,
                attrs: Attributes {
                    permissions: Some(0o644),
                    ..Attributes::default()
                },
            },
        )?;
        let handle = match parse(opened.payload())? {
            Response::Handle { handle, .. } => handle.to_vec(),
            Response::Status { code, message, .. } => {
                bail!(
                    "SFTP temp open failed (code {code}): {}",
                    String::from_utf8_lossy(message)
                )
            }
            _ => bail!("unexpected SFTP open response"),
        };

        let bytes = content.as_bytes();
        let mut offset = 0u64;
        for chunk in bytes.chunks(CHUNK_LIMIT) {
            let wid = session.alloc_id();
            let res = session.call(
                wid,
                &Request::Write {
                    id: wid,
                    handle: &handle,
                    offset,
                    data: chunk,
                },
            );
            if let Err(err) = res.and_then(|pkt| SftpSession::status_ok(&pkt)) {
                session.close_handle(&handle);
                let rid = session.alloc_id();
                let _ = session.call(
                    rid,
                    &Request::Path {
                        id: rid,
                        op: PathOp::Remove,
                        path: tmp_path.as_bytes(),
                    },
                );
                return Err(err);
            }
            offset = offset.saturating_add(chunk.len() as u64);
        }

        if session.caps.fsync {
            let fid = session.alloc_id();
            let _ = session.call(
                fid,
                &Request::Fsync {
                    id: fid,
                    handle: &handle,
                },
            );
        }
        session.close_handle(&handle);

        let rename_result = if session.caps.posix_rename {
            let id = session.alloc_id();
            session
                .call(
                    id,
                    &Request::Rename {
                        id,
                        old: tmp_path.as_bytes(),
                        new: resolved.as_bytes(),
                        replace: true,
                    },
                )
                .and_then(|pkt| SftpSession::status_ok(&pkt))
        } else {
            let id = session.alloc_id();
            match session
                .call(
                    id,
                    &Request::Rename {
                        id,
                        old: tmp_path.as_bytes(),
                        new: resolved.as_bytes(),
                        replace: false,
                    },
                )
                .and_then(|pkt| SftpSession::status_ok(&pkt))
            {
                Ok(()) => Ok(()),
                Err(_) => {
                    let del = session.alloc_id();
                    let _ = session.call(
                        del,
                        &Request::Path {
                            id: del,
                            op: PathOp::Remove,
                            path: resolved.as_bytes(),
                        },
                    );
                    let id2 = session.alloc_id();
                    session
                        .call(
                            id2,
                            &Request::Rename {
                                id: id2,
                                old: tmp_path.as_bytes(),
                                new: resolved.as_bytes(),
                                replace: false,
                            },
                        )
                        .and_then(|pkt| SftpSession::status_ok(&pkt))
                }
            }
        };

        if let Err(err) = rename_result {
            let rid = session.alloc_id();
            let _ = session.call(
                rid,
                &Request::Path {
                    id: rid,
                    op: PathOp::Remove,
                    path: tmp_path.as_bytes(),
                },
            );
            return Err(err);
        }

        let sha256 = format!("{:x}", Sha256::digest(bytes));
        Ok(sha256)
    })
    .await?
}

pub async fn mkdir(profile: SshHostProfile, path: String) -> Result<()> {
    let auth = crate::askpass::current();
    tokio::task::spawn_blocking(move || {
        let mut session = SftpSession::connect(&profile, auth)?;
        let resolved = normalize_remote_path(&mut session, &path)?;
        let id = session.alloc_id();
        let pkt = session.call(
            id,
            &Request::Mkdir {
                id,
                path: resolved.as_bytes(),
                attrs: Attributes::default(),
            },
        )?;
        SftpSession::status_ok(&pkt)
    })
    .await?
}

pub async fn rename(profile: SshHostProfile, from: String, to: String) -> Result<()> {
    let auth = crate::askpass::current();
    tokio::task::spawn_blocking(move || {
        let mut session = SftpSession::connect(&profile, auth)?;
        let from_resolved = normalize_remote_path(&mut session, &from)?;
        let to_resolved = normalize_remote_path(&mut session, &to)?;
        let id = session.alloc_id();
        let pkt = session.call(
            id,
            &Request::Rename {
                id,
                old: from_resolved.as_bytes(),
                new: to_resolved.as_bytes(),
                replace: false,
            },
        )?;
        SftpSession::status_ok(&pkt)
    })
    .await?
}

pub async fn remove(profile: SshHostProfile, path: String) -> Result<()> {
    let auth = crate::askpass::current();
    tokio::task::spawn_blocking(move || {
        let mut session = SftpSession::connect(&profile, auth)?;
        let resolved = normalize_remote_path(&mut session, &path)?;
        let lid = session.alloc_id();
        let stat_pkt = session.call(
            lid,
            &Request::Path {
                id: lid,
                op: PathOp::Lstat,
                path: resolved.as_bytes(),
            },
        )?;
        let is_dir = match parse(stat_pkt.payload())? {
            Response::Attrs { attrs, .. } => is_dir_attrs(attrs),
            Response::Status { code, message, .. } => {
                return Err(anyhow!(
                    "SFTP lstat failed (code {code}): {}",
                    String::from_utf8_lossy(message)
                ));
            }
            _ => bail!("unexpected SFTP lstat response"),
        };
        let id = session.alloc_id();
        let pkt = session.call(
            id,
            &Request::Path {
                id,
                op: if is_dir {
                    PathOp::Rmdir
                } else {
                    PathOp::Remove
                },
                path: resolved.as_bytes(),
            },
        )?;
        SftpSession::status_ok(&pkt)
    })
    .await?
}
