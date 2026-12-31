use crate::{
    NodeHandle, Packet,
    config::{ConfigPaths, Credentials},
};
use anyhow::{Context, Result, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use negiko_protocol::{ControlFrame, ControlOp as Op, SecurityMode};
use reqwest::Url;
use std::{net::IpAddr, time::Duration};
use tokio::time::{self, Instant};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};
use uuid::Uuid;

fn secure_endpoint(input: &str, tls: &str, clear: &str) -> Result<Url> {
    let url = Url::parse(input)?;
    let local = url.host_str().is_some_and(|host| {
        let h = host.trim_end_matches('.');
        h == "localhost"
            || h.ends_with(".local")
            || h.ends_with(".lan")
            || h.ends_with(".ts.net")
            || h.trim_matches(['[', ']'])
                .parse::<IpAddr>()
                .is_ok_and(|ip| match ip {
                    IpAddr::V4(ip) => {
                        ip.is_private()
                            || ip.is_loopback()
                            || matches!(ip.octets(), [100, 64..=127, _, _])
                    }
                    IpAddr::V6(ip) => ip.is_loopback(),
                })
    });
    ensure!(
        url.has_host() && (url.scheme() == tls || (local && url.scheme() == clear)),
        "public Hub endpoints require TLS"
    );
    ensure!(
        url.username().is_empty() && url.password().is_none(),
        "unexpected URL credentials"
    );
    Ok(url)
}

impl ConfigPaths {
    pub async fn claim_pairing_code(
        &self,
        hub_http_url: &str,
        code: &str,
        display_name: &str,
        os_info: &str,
    ) -> Result<Credentials> {
        let url = secure_endpoint(
            &format!(
                "{}/api/v1/nodes/pair/claim",
                hub_http_url.trim_end_matches('/')
            ),
            "https",
            "http",
        )?;
        let res = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()?
            .post(url)
            .json(&serde_json::json!({"code":code,"display_name":display_name,"os_info":os_info}))
            .send()
            .await?;
        ensure!(
            res.status().is_success(),
            "pairing refused: {}",
            res.status()
        );
        let creds: Credentials = res.json().await?;
        ensure!(
            !creds.device_token.is_empty() && !creds.node_id.is_empty(),
            "incomplete pairing credentials"
        );
        secure_endpoint(&creds.bridge_ws_url, "wss", "ws")?;
        self.save_credentials(&creds)?;
        Ok(creds)
    }
}

impl NodeHandle {
    pub async fn connect_hub(&self, credentials: Credentials) -> Result<()> {
        ensure!(self.0.config.hub.enabled, "hub disabled by configuration");
        secure_endpoint(&credentials.bridge_ws_url, "wss", "ws")?;
        let mut policy = self.0.policy.subscribe();
        let mut backoff = Duration::from_millis(250);
        loop {
            let epoch = policy
                .wait_for(|p| p.mode != SecurityMode::LocalOnly)
                .await?
                .disconnect_epoch;
            let start = Instant::now();
            // Cancel the entire connection future, including a pending handshake,
            // blocked send, or local approval. Never depend on the PTY event bus.
            tokio::select! {
                biased;
                _ = policy.wait_for(|p|p.disconnect_epoch!=epoch) => {
                    backoff=Duration::from_millis(250);
                    continue;
                }
                result=self.bridge(&credentials)=>if let Err(e)=result { eprintln!("hub disconnected: {e}"); }
            }
            if start.elapsed() >= Duration::from_secs(60) {
                backoff = Duration::from_millis(250);
            }
            tokio::select! {
                _=policy.wait_for(|p|p.disconnect_epoch!=epoch)=>{
                    backoff=Duration::from_millis(250);
                    continue;
                }
                _=time::sleep(backoff)=>{}
            }
            backoff = (backoff * 2).min(Duration::from_secs(30));
        }
    }
    async fn bridge(&self, creds: &Credentials) -> Result<()> {
        let mut request = creds.bridge_ws_url.as_str().into_client_request()?;
        let mut auth = HeaderValue::from_str(&format!("Bearer {}", creds.device_token))?;
        auth.set_sensitive(true);
        request.headers_mut().insert("authorization", auth);
        let (mut ws, _) = time::timeout(Duration::from_secs(15), connect_async(request)).await??;
        // Subscribe before hello so edits during the handshake are not lost.
        let catalog = self.0.catalog_changed.subscribe();
        let n = self.summary(creds.node_id.clone());
        let hello = Op::NodeHello {
            node_id: n.node_id,
            display_name: n.display_name,
            os_info: n.os_info,
            version: 1,
            security_mode: n.security_mode,
            agents: n.agents,
            recipes: n.recipes,
            allowed_roots: n.allowed_roots,
        };
        ws.send(Packet::control(&Uuid::new_v4().to_string(), hello).wire()?)
            .await?;
        let message = time::timeout(Duration::from_secs(10), ws.next())
            .await?
            .context("no welcome")??;
        let Message::Text(text) = message else {
            bail!("expected welcome")
        };
        let frame: ControlFrame = serde_json::from_str(&text)?;
        let Op::NodeWelcome {
            node_id,
            version: 1,
            heartbeat_ms,
        } = frame.payload
        else {
            bail!("invalid welcome")
        };
        ensure!(
            node_id == creds.node_id && (1..=300000).contains(&heartbeat_ms),
            "invalid hub identity or heartbeat"
        );
        self.pump(
            ws,
            Some((
                &node_id,
                Duration::from_millis(heartbeat_ms),
                n.security_mode,
            )),
            catalog,
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::secure_endpoint;
    #[test]
    fn cleartext_is_scoped_to_local_networks() {
        for (secure, plain) in [("https", "http"), ("wss", "ws")] {
            let accepts = |host: &str| {
                secure_endpoint(&format!("{plain}://{host}:8787"), secure, plain).is_ok()
            };
            for host in [
                "localhost",
                "127.0.0.1",
                "[::1]",
                "10.0.1.2",
                "172.16.0.1",
                "172.31.255.255",
                "192.168.1.20",
                "100.64.0.1",
                "100.127.255.254",
                "Mac.local",
                "pc.lan",
                "box.tail1234.ts.net",
            ] {
                assert!(accepts(host), "{host}");
            }
            for host in [
                "172.15.0.1",
                "172.32.0.1",
                "100.63.255.255",
                "100.128.0.1",
                "8.8.8.8",
                "localhost.example",
                "box.ts.net.example",
                "lan",
                "[2001:db8::1]",
                "box.lan@localhost",
            ] {
                assert!(!accepts(host), "{host}");
            }
            assert!(secure_endpoint(&format!("{secure}://public.example"), secure, plain).is_ok());
        }
    }
}
