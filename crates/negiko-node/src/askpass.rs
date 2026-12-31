//! One capability per OpenSSH child. The helper only relays the prompt and
//! stdout; neither its command line nor its environment contains the answer.
use crate::{Bus, Origin};
use anyhow::{Context, Result, ensure};
use negiko_protocol::ControlOp as Op;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    sync::oneshot,
};
use uuid::Uuid;
use zeroize::Zeroizing;

type Reply = oneshot::Sender<Option<Zeroizing<String>>>;
#[derive(Clone, Default)]
pub(crate) struct Broker(Arc<Mutex<HashMap<Uuid, (Origin, Reply)>>>);
#[derive(Clone)]
pub(crate) struct Channel(pub Broker, pub Bus, pub Origin);
tokio::task_local! {pub(crate) static AUTH: Channel;}
pub(crate) fn current() -> Option<Channel> {
    AUTH.try_with(Clone::clone).ok()
}
impl Broker {
    pub fn reply(&self, origin: Origin, id: Uuid, secret: Option<String>) -> Result<()> {
        let secret = secret.map(Zeroizing::new);
        ensure!(
            secret
                .as_ref()
                .is_none_or(|s| s.len() <= 8192 && !s.contains(['\0', '\r', '\n'])),
            "invalid SSH response"
        );
        let mut pending = self.0.lock().unwrap();
        ensure!(
            pending.get(&id).is_some_and(|(owner, _)| origin == *owner),
            "unknown SSH prompt"
        );
        pending
            .remove(&id)
            .unwrap()
            .1
            .send(secret)
            .map_err(|_| anyhow::anyhow!("expired SSH prompt"))
    }
}
struct Pending(Broker, Uuid);
impl Drop for Pending {
    fn drop(&mut self) {
        self.0.0.lock().unwrap().remove(&self.1);
    }
}

pub(crate) struct Guard {
    task: tokio::task::JoinHandle<()>,
    #[cfg(unix)]
    _dir: tempfile::TempDir,
}
impl Drop for Guard {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub(crate) fn install(
    cmd: &mut std::process::Command,
    args: &mut [String],
    host: &str,
    channel: Option<Channel>,
) -> Result<Option<Guard>> {
    let Some(Channel(broker, bus, origin)) = channel else {
        return Ok(None);
    };
    let socket = std::net::TcpListener::bind("127.0.0.1:0")?;
    socket.set_nonblocking(true)?;
    let listener = TcpListener::from_std(socket)?;
    let cookie = Uuid::new_v4().to_string();
    #[cfg(unix)]
    let dir = tempfile::Builder::new()
        .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700))
        .tempdir()?;
    #[cfg(unix)]
    let helper = {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.path().join("askpass");
        std::fs::write(
            &path,
            r#"#!/bin/bash -p
exec 3<>/dev/tcp/127.0.0.1/$NEGIKO_AUTH_PORT || exit 1
printf '%s\0%s\0' "$NEGIKO_AUTH_COOKIE" "$1" >&3 || exit 1
IFS= read -r marker <&3 || exit 1
[[ "$marker" == OK ]] || exit 1
exec /bin/cat <&3
"#,
        )?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))?;
        path
    };
    #[cfg(not(unix))]
    let helper = std::env::current_exe()?.with_file_name("negikod.exe");
    for a in args {
        if a == "-oBatchMode=yes" {
            *a = "-oBatchMode=no".into()
        }
    }
    cmd.env("SSH_ASKPASS", helper)
        .env("SSH_ASKPASS_REQUIRE", "force")
        .env("DISPLAY", "negiko:0")
        .env("NEGIKO_AUTH_COOKIE", &cookie)
        .env(
            "NEGIKO_AUTH_PORT",
            listener.local_addr()?.port().to_string(),
        );
    let host_id = host.to_owned();
    let task = tokio::spawn(async move {
        let serve = async {
            for _ in 0..8 {
                let (mut socket, _) = listener.accept().await?;
                let mut buf = Vec::new();
                let mut reader = BufReader::new((&mut socket).take(4096));
                reader.read_until(0, &mut buf).await?;
                if buf.strip_suffix(&[0]) != Some(cookie.as_bytes()) {
                    continue;
                }
                buf.clear();
                reader.read_until(0, &mut buf).await?;
                ensure!(buf.pop() == Some(0), "invalid SSH prompt");
                let prompt = String::from_utf8_lossy(&buf).into_owned();
                let echo = prompt.contains("yes/no");
                let prompt_id = Uuid::new_v4();
                let (tx, rx) = oneshot::channel();
                broker.0.lock().unwrap().insert(prompt_id, (origin, tx));
                let _pending = Pending(broker.clone(), prompt_id);
                bus.emit(
                    "",
                    Op::SshAuthPrompt {
                        prompt_id,
                        host_id: host_id.clone(),
                        prompt,
                        echo,
                    },
                );
                let secret = rx.await?.context("SSH prompt declined")?;
                socket.write_all(b"OK\n").await?;
                socket.write_all(secret.as_bytes()).await?;
                socket.write_all(b"\n").await?;
            }
            Ok::<_, anyhow::Error>(())
        };
        let _ = tokio::time::timeout(Duration::from_secs(30), serve).await;
    });
    Ok(Some(Guard {
        task,
        #[cfg(unix)]
        _dir: dir,
    }))
}
