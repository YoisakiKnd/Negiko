use anyhow::{Context, Result, bail, ensure};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    process::{Child, Command},
    time::timeout,
};

#[derive(Clone, Debug)]
pub struct BrowserOptions {
    pub headless: bool,
    pub allow_private_network: bool,
    /// Trusted operator configuration; never populated from a tool call.
    pub endpoint: Option<String>,
    pub executable: Option<PathBuf>,
}
impl Default for BrowserOptions {
    fn default() -> Self {
        Self {
            headless: true,
            allow_private_network: false,
            endpoint: None,
            executable: None,
        }
    }
}

pub fn discover() -> Option<PathBuf> {
    let mut paths = Vec::new();
    for app in [
        "Google Chrome",
        "Brave Browser",
        "Microsoft Edge",
        "Chromium",
    ] {
        let rel = format!("Applications/{app}.app/Contents/MacOS/{app}");
        paths.push(PathBuf::from("/").join(&rel));
        if let Some(home) = std::env::var_os("HOME") {
            paths.push(PathBuf::from(home).join(&rel))
        }
    }
    #[cfg(windows)]
    for root in ["LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)"] {
        if let Some(dir) = std::env::var_os(root) {
            for name in [
                "Google/Chrome/Application/chrome.exe",
                "BraveSoftware/Brave-Browser/Application/brave.exe",
                "Microsoft/Edge/Application/msedge.exe",
                "Chromium/Application/chrome.exe",
            ] {
                paths.push(PathBuf::from(&dir).join(name));
            }
        }
    }
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path).filter(|p| p.is_absolute()) {
            for name in [
                "google-chrome",
                "google-chrome-stable",
                "brave-browser",
                "microsoft-edge",
                "chromium",
                "chromium-browser",
            ] {
                paths.push(dir.join(name));
            }
        }
    }
    paths.into_iter().find(|p| p.is_file())
}
pub(crate) struct Managed {
    child: Child,
    _profile: tempfile::TempDir,
    #[cfg(unix)]
    group: rustix::process::Pid,
}
impl Managed {
    pub fn pid(&self) -> Option<u32> {
        self.child.id()
    }
    pub async fn reap(&mut self) -> Result<()> {
        if timeout(Duration::from_secs(3), self.child.wait())
            .await
            .is_err()
        {
            self.kill();
            self.child.wait().await?;
        }
        Ok(())
    }
    fn kill(&mut self) {
        #[cfg(unix)]
        let _ = rustix::process::kill_process_group(self.group, rustix::process::Signal::KILL);
        #[cfg(windows)]
        if let Some(pid) = self.pid() {
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .output();
        }
        let _ = self.child.start_kill();
    }
}
impl Drop for Managed {
    fn drop(&mut self) {
        self.kill();
    }
}
async fn resolve(endpoint: &str) -> Result<String> {
    let mut url = reqwest::Url::parse(endpoint)?;
    if matches!(url.scheme(), "ws" | "wss") {
        return Ok(url.into());
    }
    ensure!(
        url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost")),
        "HTTP CDP discovery requires loopback"
    );
    url.set_path("/json/version");
    let mut res = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::none())
        .build()?
        .get(url)
        .send()
        .await?
        .error_for_status()?;
    let mut buf = Vec::new();
    while let Some(chunk) = res.chunk().await? {
        ensure!(
            buf.len() + chunk.len() <= 65536,
            "oversized CDP version response"
        );
        buf.extend(chunk);
    }
    let v: serde_json::Value = serde_json::from_slice(&buf)?;
    let ws = reqwest::Url::parse(
        v["webSocketDebuggerUrl"]
            .as_str()
            .context("missing CDP endpoint")?,
    )?;
    ensure!(
        ws.scheme() == "ws" && matches!(ws.host_str(), Some("127.0.0.1" | "[::1]" | "localhost")),
        "unexpected debugger host"
    );
    Ok(ws.into())
}
pub(crate) async fn launch(opts: &BrowserOptions) -> Result<(String, Option<Managed>)> {
    if let Some(ep) = &opts.endpoint {
        return Ok((resolve(ep).await?, None));
    }
    let exe = opts
        .executable
        .clone()
        .or_else(discover)
        .context("no Chromium browser installed")?;
    let profile = tempfile::Builder::new()
        .prefix("negiko-browser-")
        .tempdir()?;
    let mut cmd = Command::new(exe);
    cmd.arg(format!("--user-data-dir={}", profile.path().display()))
        .args([
            "--remote-debugging-port=0",
            "--remote-debugging-address=127.0.0.1",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-sync",
            "--disable-extensions",
            "--disable-quic",
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            "--disk-cache-size=8388608",
        ]);
    if opts.headless {
        cmd.arg("--headless=new");
    }
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd
        .arg("about:blank")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let err = child.stderr.take().context("no Chromium stderr")?;
    let managed = Managed {
        #[cfg(unix)]
        group: rustix::process::Pid::from_raw(child.id().context("no browser pid")? as i32)
            .context("invalid pid")?,
        child,
        _profile: profile,
    };
    let mut stream = BufReader::new(err);
    let ep = timeout(Duration::from_secs(15), async {
        let mut line = String::new();
        for _ in 0..4096 {
            line.clear();
            let n = (&mut stream).take(16384).read_line(&mut line).await?;
            if n == 0 {
                break;
            }
            if let Some(ep) = line.trim().strip_prefix("DevTools listening on ")
                && ep.starts_with("ws://127.0.0.1:")
            {
                return Ok(ep.to_owned());
            }
        }
        bail!("Chrome exited before opening DevTools")
    })
    .await
    .context("Chrome startup timeout")??;
    tokio::spawn(async move {
        let _ = tokio::io::copy(&mut stream, &mut tokio::io::sink()).await;
    });
    Ok((ep, Some(managed)))
}
