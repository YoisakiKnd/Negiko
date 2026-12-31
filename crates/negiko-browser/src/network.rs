//! A URL preflight alone is insufficient for redirects, subresources and DNS
//! rebinding. Public contexts use a fail-closed HTTP/CONNECT proxy, including
//! for loopback (Chrome's implicit proxy bypass is explicitly removed).
use anyhow::{Context, Result, ensure};
use reqwest::Url;
use std::{
    net::{IpAddr, SocketAddr},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream, lookup_host},
    task::{JoinHandle, JoinSet},
    time::timeout,
};

fn public(ip: IpAddr) -> bool {
    if let IpAddr::V6(v6) = ip {
        if let Some(mapped) = v6.to_ipv4_mapped() {
            return public(mapped.into());
        }
        // Reject transition/tunneling addresses as well as non-global unicast.
        let s = v6.segments();
        if s[0] & 0xe000 != 0x2000 || s[0] == 0x2002 || (s[0] == 0x2001 && s[1] < 0x200) {
            return false;
        }
    }
    negiko_llm::web::is_global_ip(ip)
}
async fn resolve(url: &Url) -> Result<SocketAddr> {
    let host = url
        .host_str()
        .context("missing host")?
        .trim_matches(['[', ']']);
    let h = host.trim_end_matches('.');
    ensure!(
        h != "localhost"
            && ![".localhost", ".local", ".internal"]
                .iter()
                .any(|s| h.ends_with(s)),
        "blocked local hostname"
    );
    let port = url.port_or_known_default().context("missing port")?;
    let mut addresses = timeout(Duration::from_secs(4), lookup_host((host, port))).await??;
    let first = addresses.next().context("no DNS answers")?;
    ensure!(
        public(first.ip()) && addresses.all(|a| public(a.ip())),
        "blocked non-public destination"
    );
    Ok(first)
}
pub async fn validate_url(raw: &str, allow_private_network: bool) -> Result<Url> {
    ensure!(
        raw.len() <= 8192 && !raw.contains(char::is_control),
        "invalid URL"
    );
    let url = Url::parse(raw)?;
    ensure!(
        matches!(url.scheme(), "http" | "https")
            && url.username().is_empty()
            && url.password().is_none(),
        "only HTTP(S) without credentials allowed"
    );
    if !allow_private_network {
        resolve(&url).await?;
    }
    Ok(url)
}
pub(crate) struct Proxy {
    pub url: String,
    task: JoinHandle<()>,
}
impl Drop for Proxy {
    fn drop(&mut self) {
        self.task.abort()
    }
}
impl Proxy {
    pub async fn start() -> Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}", listener.local_addr()?);
        let task = tokio::spawn(async move {
            let mut workers = JoinSet::new();
            loop {
                tokio::select! {
                    Some(_)=workers.join_next(),if !workers.is_empty()=>(),
                    r=listener.accept()=>{
                        let Ok((socket,_))=r else{break};
                        if workers.len()<64 {workers.spawn(timeout(Duration::from_secs(90),relay(socket)));}
                    }
                }
            }
        });
        Ok(Self { url, task })
    }
}
async fn relay(socket: TcpStream) -> Result<()> {
    let mut client = BufReader::new(socket);
    let mut line = String::new();
    (&mut client).take(16384).read_line(&mut line).await?;
    let mut fields = line.split_ascii_whitespace();
    let method = fields.next().context("missing method")?;
    let target = fields.next().context("missing target")?;
    let tunnel = method == "CONNECT";
    let url = if tunnel {
        Url::parse(&format!("https://{target}"))?
    } else {
        Url::parse(target)?
    };
    ensure!(
        url.scheme() == if tunnel { "https" } else { "http" },
        "invalid proxy request"
    );
    let addr = resolve(&url).await?;
    let mut upstream = timeout(Duration::from_secs(6), TcpStream::connect(addr)).await??;
    if tunnel {
        let mut headers = (&mut client).take(32768);
        loop {
            let mut buf = Vec::new();
            ensure!(
                headers.read_until(b'\n', &mut buf).await? > 0,
                "short CONNECT"
            );
            if buf == b"\r\n" {
                break;
            }
        }
        client
            .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            .await?;
    } else {
        // Never resolve the hostname again, even for subsequent requests.
        let mut origin = url.path().to_owned();
        if let Some(q) = url.query() {
            origin.push('?');
            origin.push_str(q);
        }
        upstream
            .write_all(format!("{method} {origin} HTTP/1.1\r\n").as_bytes())
            .await?;
    }
    tokio::io::copy_bidirectional(&mut client, &mut upstream).await?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn ssrf() {
        for raw in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,hi",
            "chrome://settings",
            "http://169.254.169.254/",
            "http://127.1/",
            "http://2130706433",
            "http://10.1.2.3",
            "http://100.64.1.1",
            "http://[::ffff:127.0.0.1]",
            "http://[fe80::1]",
            "http://[fc00::1]",
            "http://localhost.",
        ] {
            assert!(validate_url(raw, false).await.is_err(), "{raw}");
        }
        assert!(validate_url("file:///etc/passwd", true).await.is_err());
        assert!(validate_url("http://127.0.0.1:8888", true).await.is_ok());
    }
}
