use anyhow::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signer, SigningKey};
use futures_util::{SinkExt, StreamExt};
use negiko_node::{
    NodeHandle,
    Origin::{self, Hub, Local},
    Packet,
    config::{ConfigPaths, NodeConfig},
    mobile_pairing::{MobileEnvelope, decrypt_mobile_frame, encrypt_mobile_frame, mobile_shared_key},
};
use negiko_protocol::{
    BrowserGate, BrowserStep, ControlFrame, ControlOp as Op, PendingApprovalSummary, SecurityMode,
};
use serde_json::{Value, json};
use std::{fs, time::Duration};
use tokio::time::timeout;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Message, client::IntoClientRequest},
};
use x25519_dalek::{PublicKey, StaticSecret};

fn frame(payload: Op) -> ControlFrame {
    ControlFrame {
        id: "test".into(),
        target_node_id: None,
        payload,
    }
}
async fn call(node: &NodeHandle, origin: Origin, op: Op) -> Op {
    let Packet::Control(reply) = node.request(origin, frame(op)).await else {
        panic!("expected JSON")
    };
    reply.payload
}
async fn rejected(node: &NodeHandle, op: Op) {
    assert!(matches!(call(node, Hub, op).await, Op::Error { .. }));
}
fn signing() -> SigningKey {
    SigningKey::from_bytes(&[7; 32])
}
fn secret() -> StaticSecret {
    StaticSecret::from([9; 32])
}
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
async fn ticket(node: &NodeHandle) -> Op {
    let Op::MobilePairTicket {
        ticket_id,
        pin,
        pairing_uri,
        qr_svg,
        expires_at_ms,
        ..
    } = call(node, Local, Op::MobilePairCreate).await
    else {
        panic!()
    };
    assert!(qr_svg.contains("<svg"));
    assert_eq!(pin.len(), 6);
    assert!(pin.bytes().all(|b| b.is_ascii_digit()));
    assert!(pairing_uri.starts_with(&format!("negiko://pair?ticket={ticket_id}&pin={pin}&lan=")));
    assert!((290_000..=300_000).contains(&(expires_at_ms - now())));
    Op::MobilePairClaim {
        ticket_id,
        pin,
        device_name: "phone".into(),
        platform: "ios".into(),
        ed25519_pubkey_b64: STANDARD.encode(signing().verifying_key().to_bytes()),
        x25519_pubkey_b64: STANDARD.encode(PublicKey::from(&secret()).as_bytes()),
    }
}
async fn pair(node: &NodeHandle) -> String {
    let Op::MobilePairClaimed { device_id, .. } = call(node, Hub, ticket(node).await).await else {
        panic!()
    };
    device_id
}
fn grant(device_id: &str) -> Op {
    Op::MobileDeviceUpdate {
        device_id: device_id.into(),
        can_approve_high_risk: true,
    }
}
fn revoke(device_id: &str) -> Op {
    Op::MobileDeviceRevoke {
        device_id: device_id.into(),
    }
}
fn enable(root: Option<String>) -> Op {
    Op::MobileConfigSet {
        lan_enabled: true,
        bind_port: Some(0),
        static_web_dir: root,
    }
}
async fn pending(node: &NodeHandle) -> Vec<PendingApprovalSummary> {
    let Op::MobileApprovalsState { items } = call(node, Hub, Op::MobilePendingApprovals).await
    else {
        panic!()
    };
    items
}
fn signed(device_id: &str, p: &PendingApprovalSummary, choice: &str, timestamp_ms: i64) -> Op {
    let message = format!(
        "negiko-mobile-approve-v1:{device_id}:{}:{}:{}:{choice}:{timestamp_ms}",
        p.kind, p.session_id, p.request_id
    );
    Op::MobileDecide {
        device_id: device_id.into(),
        kind: p.kind.clone(),
        session_id: p.session_id.clone(),
        request_id: p.request_id.clone(),
        choice: choice.into(),
        timestamp_ms,
        signature_b64: STANDARD.encode(signing().sign(message.as_bytes()).to_bytes()),
    }
}

#[tokio::test]
async fn local_admin_one_shot_tickets_and_private_persistence() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let config = NodeConfig {
        paths: Some(ConfigPaths::resolve(Some(dir.path().into()))?),
        ..Default::default()
    };
    let node = NodeHandle::new(config.clone())?;
    rejected(&node, Op::MobilePairCreate).await;
    rejected(&node, enable(None)).await;
    let good = ticket(&node).await;
    let mut bad = good.clone();
    if let Op::MobilePairClaim { pin, .. } = &mut bad {
        *pin = "wrong".into();
    }
    for _ in 0..5 {
        rejected(&node, bad.clone()).await;
    }
    rejected(&node, good).await;
    let claim = ticket(&node).await;
    let Op::MobilePairClaimed {
        device_id,
        session_token,
        node_ed25519_pubkey_b64: ed,
        node_x25519_pubkey_b64: x,
        ..
    } = call(&node, Hub, claim.clone()).await
    else {
        panic!()
    };
    rejected(&node, claim).await;
    rejected(&node, grant(&device_id)).await;
    rejected(&node, revoke(&device_id)).await;
    drop(node);
    let data = fs::read_to_string(dir.path().join("paired_mobiles.json"))?;
    assert!(!data.contains(&session_token));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for file in ["device_identity.json", "paired_mobiles.json"] {
            assert_eq!(
                fs::metadata(dir.path().join(file))?.permissions().mode() & 0o777,
                0o600
            );
        }
    }
    let node = NodeHandle::new(config)?;
    let Op::MobileState {
        config,
        devices,
        node_ed25519_pubkey_b64,
        node_x25519_pubkey_b64,
        ..
    } = call(&node, Local, Op::MobileStatus).await
    else {
        panic!()
    };
    assert!(!config.lan_enabled);
    assert_eq!(config.bind_port, 18420);
    assert_eq!(ed, node_ed25519_pubkey_b64);
    assert_eq!(x, node_x25519_pubkey_b64);
    assert_eq!(devices[0].device_id, device_id);
    assert!(!devices[0].can_approve_high_risk);
    Ok(())
}

#[tokio::test]
async fn http_pwa_claim_encrypted_resume_and_live_revocation() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let web = dir.path().join("public");
    fs::create_dir(&web)?;
    fs::write(
        web.join("index.html"),
        "<html><head></head><body>Negiko</body></html>",
    )?;
    fs::write(web.join("app.wasm"), b"wasm")?;
    fs::write(dir.path().join("outside.js"), b"outside")?;
    #[cfg(unix)]
    std::os::unix::fs::symlink("../outside.js", web.join("link.js"))?;
    let node = NodeHandle::new(NodeConfig::default())?;
    let Op::MobileState {
        lan_urls,
        listening_addr,
        ..
    } = call(&node, Local, enable(Some(web.display().to_string()))).await
    else {
        panic!()
    };
    assert!(listening_addr.unwrap().starts_with("0.0.0.0:"));
    let base = lan_urls.last().unwrap();
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()?;
    let get = |path: &str| client.get(format!("{base}/{path}")).send();
    let info = get("api/v1/mobile/info").await?;
    assert_eq!(info.headers()["access-control-allow-origin"], "*");
    let info: Value = info.json().await?;
    assert_eq!(info["version"], env!("CARGO_PKG_VERSION"));
    let manifest: Value = get("manifest.webmanifest").await?.json().await?;
    assert_eq!(manifest["display"], "standalone");
    assert_eq!(manifest["icons"][0]["src"], "/apple-touch-icon.png");
    assert!(
        get("apple-touch-icon.png")
            .await?
            .bytes()
            .await?
            .starts_with(&[137, 80, 78, 71])
    );
    let page = get("").await?.text().await?;
    assert!(page.contains("viewport-fit=cover") && page.contains("apple-mobile-web-app-capable"));
    assert_eq!(
        get("app.wasm").await?.headers()["content-type"],
        "application/wasm"
    );
    for path in ["%2e%2e%2foutside.js", "link.js", "outside.js"] {
        assert_eq!(get(path).await?.status(), 404);
    }
    let claim = ticket(&node).await;
    let url = format!("{base}/api/v1/mobile/claim");
    let mut bad = serde_json::to_value(&claim)?;
    bad["pin"] = json!("wrong");
    assert_eq!(client.post(&url).json(&bad).send().await?.status(), 401);
    let Op::MobilePairClaimed {
        device_id,
        session_token,
        node_x25519_pubkey_b64,
        ..
    } = client
        .post(&url)
        .json(&claim)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?
    else {
        panic!()
    };
    assert_eq!(info["node_x25519_pubkey_b64"], node_x25519_pubkey_b64);
    assert_eq!(client.post(&url).json(&claim).send().await?.status(), 401);
    let endpoint = format!("{}/ws/mobile", base.replacen("http:", "ws:", 1));
    assert!(
        connect_async(format!("{endpoint}?token=wrong"))
            .await
            .is_err()
    );
    let ws_url = format!("{endpoint}?token={session_token}");
    let (mut ws, _) = connect_async(&ws_url).await?;
    let ping = frame(Op::NodePing { timestamp_ms: 42 });
    ws.send(Message::text(serde_json::to_string(&ping)?))
        .await?;
    let pong = timeout(Duration::from_secs(3), ws.next()).await?.unwrap()?;
    let value: Value = serde_json::from_str(pong.to_text()?)?;
    assert_eq!(value["seq"], 1);
    assert_eq!(value["payload"]["op"], "node.pong");
    let key = mobile_shared_key(&secret(), &node_x25519_pubkey_b64)?;
    let envelope = encrypt_mobile_frame(&key, &device_id, &serde_json::to_vec(&ping)?)?;
    let mut tampered = envelope.clone();
    let mut bytes = STANDARD.decode(&tampered.ciphertext_b64)?;
    bytes[0] ^= 1;
    tampered.ciphertext_b64 = STANDARD.encode(bytes);
    assert!(decrypt_mobile_frame(&key, &device_id, &tampered).is_err());
    assert!(decrypt_mobile_frame(&key, "wrong-device", &envelope).is_err());
    ws.send(Message::text(serde_json::to_string(&envelope)?))
        .await?;
    let encrypted = timeout(Duration::from_secs(3), ws.next()).await?.unwrap()?;
    let decrypt = |msg: &Message| -> Result<ControlFrame> {
        let e = serde_json::from_str(msg.to_text()?)?;
        Ok(serde_json::from_slice(&decrypt_mobile_frame(
            &key, &device_id, &e,
        )?)?)
    };
    assert_eq!(
        decrypt(&encrypted)?.payload,
        Op::NodePong { timestamp_ms: 42 }
    );
    ws.close(None).await?;
    drop(ws);
    // A shared event arriving with no connected client must not be lost.
    let policy = Op::NodePolicy {
        security_mode: SecurityMode::FullTrust,
    };
    assert_eq!(call(&node, Local, policy.clone()).await, Op::Ack);
    let mut req = format!("{endpoint}?resume_seq=1").into_client_request()?;
    req.headers_mut()
        .insert("Authorization", format!("Bearer {session_token}").parse()?);
    let (mut ws, _) = connect_async(req).await?;
    assert_eq!(
        timeout(Duration::from_secs(3), ws.next()).await?.unwrap()?,
        encrypted
    );
    assert_eq!(
        decrypt(&timeout(Duration::from_secs(3), ws.next()).await?.unwrap()?)?.payload,
        policy
    );
    assert!(matches!(
        call(&node, Local, revoke(&device_id)).await,
        Op::MobileState { .. }
    ));
    assert!(matches!(
        timeout(Duration::from_secs(3), ws.next()).await?,
        None | Some(Err(_) | Ok(Message::Close(_)))
    ));
    assert!(connect_async(&ws_url).await.is_err());
    Ok(())
}

#[tokio::test]
async fn signed_browser_gate_is_scoped_single_use_and_fails_closed() -> Result<()> {
    if negiko_browser::discover().is_none() {
        return Ok(());
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let web = axum::Router::new().route("/",axum::routing::get(|| async {
        axum::response::Html(r#"<title>Test</title><button onclick="this.innerText='Done'">Confirm Purchase</button>"#)
    }));
    let server = tokio::spawn(async move { axum::serve(listener, web).await.unwrap() });
    let node = NodeHandle::new(NodeConfig::default())?;
    let phone = pair(&node).await;
    let config = negiko_protocol::BrowserEngineConfig {
        allowed_local_ports: vec![addr.port()],
        ..Default::default()
    };
    assert!(matches!(
        call(&node, Local, Op::BrowserConfigSet { config }).await,
        Op::BrowserConfigState { .. }
    ));
    let Op::BrowserSessionOutput { session_id, output } = call(
        &node,
        Local,
        Op::BrowserOpen {
            url: format!("http://{addr}/"),
            allow_private_network: false,
            headless: true,
        },
    )
    .await
    else {
        panic!("browser open failed")
    };
    let target_ref = output
        .text
        .lines()
        .find(|l| l.contains("Confirm Purchase"))
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap()
        .into();
    let act = Op::BrowserAct {
        session_id,
        step: BrowserStep::Click {
            target_ref,
            double: false,
        },
        full: false,
    };
    for round in 0..2 {
        let Op::BrowserSessionOutput { output, .. } = call(&node, Local, act.clone()).await else {
            panic!()
        };
        assert!(matches!(
            output.gate,
            Some(BrowserGate::ApprovalRequired { .. })
        ));
        let items = pending(&node).await;
        assert_eq!(items.len(), 1);
        let p = &items[0];
        assert_eq!(p.kind, "browser");
        assert_eq!(p.session_id, session_id.to_string());
        let valid = signed(&phone, p, "once", now());
        if round == 0 {
            rejected(&node, valid.clone()).await;
            assert!(matches!(
                call(&node, Local, grant(&phone)).await,
                Op::MobileState { .. }
            ));
            let mut tampered = valid.clone();
            if let Op::MobileDecide { choice, .. } = &mut tampered {
                *choice = "deny".into();
            }
            rejected(&node, tampered).await;
            rejected(&node, signed(&phone, p, "once", now() - 120_001)).await;
            rejected(&node, signed(&phone, p, "once", now() + 180_000)).await;
            rejected(&node, signed("unknown", p, "once", now())).await;
            assert!(matches!(
                call(&node, Local, revoke(&phone)).await,
                Op::MobileState { .. }
            ));
            rejected(&node, valid).await;
            assert_eq!(pending(&node).await, items);
            assert_eq!(
                call(
                    &node,
                    Local,
                    Op::BrowserDecide {
                        session_id,
                        request_id: p.request_id.parse()?,
                        allow: false
                    }
                )
                .await,
                Op::Ack
            );
        } else {
            let next = pair(&node).await;
            call(&node, Local, grant(&next)).await;
            let decision = signed(&next, p, "once", now());
            assert_eq!(call(&node, Hub, decision.clone()).await, Op::Ack);
            assert!(
                matches!(call(&node,Hub,decision).await,Op::Error{message,..} if message.contains("redeemed"))
            );
        }
        assert!(pending(&node).await.is_empty());
    }
    assert!(
        matches!(call(&node,Local,act).await,Op::BrowserSessionOutput{output,..} if output.text.contains("Done"))
    );
    call(&node, Local, Op::BrowserClose { session_id }).await;
    server.abort();
    Ok(())
}

#[tokio::test]
async fn signed_acp_choice_resolves_the_live_sdk_permission() -> Result<()> {
    use negiko_protocol::{ContentBlock, UnifiedEvent};
    // Use the same real ACP stdio fixture as the middleware suite.
    let build = tokio::process::Command::new(env!("CARGO"))
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .args([
            "build",
            "--offline",
            "--example",
            "acp_probe",
            "--message-format=json",
        ])
        .output()
        .await?;
    assert!(
        build.status.success(),
        "{}",
        String::from_utf8_lossy(&build.stderr)
    );
    let exe = String::from_utf8(build.stdout)?
        .lines()
        .filter_map(|s| serde_json::from_str::<Value>(s).ok())
        .find_map(|v| v["executable"].as_str().map(str::to_owned))
        .unwrap();
    let dir = tempfile::tempdir()?;
    let mut config = NodeConfig {
        allowed_roots: vec![dir.path().into()],
        ..Default::default()
    };
    config.acp_agents.insert(
        "probe".into(),
        serde_json::from_value(json!({"label":"probe","command":exe}))?,
    );
    let node = NodeHandle::new(config)?;
    let phone = pair(&node).await;
    call(&node, Local, grant(&phone)).await;
    let mut events = node.subscribe();
    let Op::AcpSpawned { session_id, .. } = call(
        &node,
        Local,
        Op::AcpSpawn {
            agent: "probe".into(),
            cwd: dir.path().display().to_string(),
            resume_session: None,
            ssh_host_id: None,
        },
    )
    .await
    else {
        panic!("ACP spawn failed")
    };
    assert_eq!(
        call(
            &node,
            Local,
            Op::AcpPrompt {
                session_id,
                delivery: Default::default(),
                blocks: vec![ContentBlock::Text {
                    text: "edit".into()
                }],
            }
        )
        .await,
        Op::Ack
    );
    timeout(Duration::from_secs(5), async {
        loop {
            let Packet::Control(frame) = events.recv().await.unwrap() else {
                continue;
            };
            let Op::AcpEvent { event, .. } = frame.payload else {
                continue;
            };
            match event {
                UnifiedEvent::PermissionRequired { request_id, .. } => {
                    let items = pending(&node).await;
                    assert_eq!(items.len(), 1);
                    assert_eq!(items[0].kind, "acp");
                    assert_eq!(items[0].request_id, request_id);
                    assert_eq!(
                        call(&node, Hub, signed(&phone, &items[0], "no", now())).await,
                        Op::Ack
                    );
                    assert!(pending(&node).await.is_empty());
                }
                UnifiedEvent::PermissionResolved {
                    chosen_option_id, ..
                } => {
                    assert_eq!(chosen_option_id, "no");
                    break;
                }
                _ => (),
            }
        }
    })
    .await?;
    call(&node, Local, Op::AcpClose { session_id }).await;
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn signed_ssh_reply_reaches_the_pending_child() -> Result<()> {
    let Some(server) = ["/usr/libexec/sftp-server", "/usr/lib/openssh/sftp-server"]
        .into_iter()
        .find(|p| std::path::Path::new(p).is_file())
    else {
        return Ok(());
    };
    let cmd = r#"answer=$("$SSH_ASKPASS" 'Password:') || exit 2
    test "$answer" = 'a:b' || exit 3
    exec "$1""#;
    let dir = tempfile::tempdir()?;
    let root = dir.path().canonicalize()?;
    let node = NodeHandle::new(NodeConfig {
        allowed_roots: vec![root.clone()],
        ssh_hosts: vec![serde_json::from_value(
            json!({"id":"fixture","label":"fixture","host":"localhost","sftp_command_override":["/bin/sh","-c",cmd,"fixture",server]}),
        )?],
        ..Default::default()
    })?;
    let phone = pair(&node).await;
    call(&node, Local, grant(&phone)).await;
    let mut events = node.subscribe();
    let n = node.clone();
    let task = tokio::spawn(async move {
        call(
            &n,
            Local,
            Op::SftpListDir {
                ssh_host_id: "fixture".into(),
                path: root.display().to_string(),
            },
        )
        .await
    });
    timeout(Duration::from_secs(5), events.recv()).await??;
    let prompts = pending(&node).await;
    assert_eq!(prompts[0].kind, "ssh_auth");
    assert_eq!(
        call(&node, Hub, signed(&phone, &prompts[0], "a:b", now())).await,
        Op::Ack
    );
    assert!(matches!(
        timeout(Duration::from_secs(5), task).await??,
        Op::SftpEntries { .. }
    ));
    assert!(pending(&node).await.is_empty());
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn binary_terminal_and_snapshot_use_remote_scope() -> Result<()> {
    use negiko_protocol::{BinaryFrame, FrameKind};
    let dir = tempfile::tempdir()?;
    let node = NodeHandle::new(NodeConfig {
        allowed_roots: vec![dir.path().into()],
        security_mode: SecurityMode::FullTrust,
        ..Default::default()
    })?;
    let Op::MobileState { lan_urls, .. } = call(&node, Local, enable(None)).await else {
        panic!()
    };
    let Op::MobilePairClaimed { session_token, .. } = call(&node, Hub, ticket(&node).await).await
    else {
        panic!()
    };
    let url = format!(
        "{}/ws/mobile?token={session_token}",
        lan_urls.last().unwrap().replace("http:", "ws:")
    );
    let (mut ws, _) = connect_async(url).await?;
    let open = Op::PtyOpen {
        shell_integration: None,
        cwd: dir.path().display().to_string(),
        program: Some("/bin/cat".into()),
        args: vec![],
        rows: 12,
        cols: 48,
        ssh_host_id: None,
        env: Default::default(),
    };
    let Op::PtyOpened {
        session_id: private,
    } = call(&node, Local, open.clone()).await
    else {
        panic!()
    };
    let input = |session_id| {
        Message::binary(
            BinaryFrame {
                session_id,
                kind: FrameKind::PtyStdin,
                payload: b"mobile-echo\n",
            }
            .encode(),
        )
    };
    ws.send(input(private)).await?;
    let err = timeout(Duration::from_secs(5), ws.next()).await?.unwrap()?;
    assert!(err.to_text()?.contains("private PTY"));
    ws.send(Message::text(serde_json::to_string(&frame(open))?))
        .await?;
    let reply = timeout(Duration::from_secs(5), ws.next()).await?.unwrap()?;
    let Op::PtyOpened { session_id } =
        serde_json::from_str::<ControlFrame>(reply.to_text()?)?.payload
    else {
        panic!()
    };
    ws.send(input(session_id)).await?;
    let bytes = timeout(Duration::from_secs(5), ws.next())
        .await?
        .unwrap()?
        .into_data();
    let output = BinaryFrame::decode(&bytes)?;
    assert_eq!(output.kind, FrameKind::PtyStdout);
    assert_eq!(output.session_id, session_id);
    assert!(String::from_utf8_lossy(output.payload).contains("mobile-echo"));
    ws.send(Message::text(serde_json::to_string(&frame(
        Op::PtySnapshotRequest { session_id },
    ))?))
    .await?;
    timeout(Duration::from_secs(5), async {
        loop {
            let bytes = ws.next().await.unwrap().unwrap().into_data();
            let frame = BinaryFrame::decode(&bytes).unwrap();
            if frame.kind == FrameKind::ScreenSnapshot {
                assert_eq!(frame.session_id, session_id);
                break;
            }
        }
    })
    .await?;
    for session_id in [session_id, private] {
        call(&node, Local, Op::PtyClose { session_id }).await;
    }
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn native_agent_local_and_signed_mobile_decisions() -> Result<()> {
    use AgentRunState::*;
    use negiko_protocol::{
        AgentDriverMode, AgentRunState, AgentStateSource, BinaryFrame, FrameKind, PtySessionKind,
    };
    let dir = tempfile::tempdir()?;
    let mut config = NodeConfig {
        security_mode: SecurityMode::FullTrust,
        allowed_roots: vec![dir.path().into()],
        paths: Some(ConfigPaths::resolve(Some(dir.path().into()))?),
        ..Default::default()
    };
    let codex = config.acp_agents.get_mut("codex").unwrap();
    codex.tui_command = Some("/bin/sh".into());
    // Exercise actual PTY bytes. The prompt and every subsequent key must be
    // exact: an extra Enter, duplicate paste or unapproved key fails the stub.
    codex.tui_args=vec!["-c".into(),r#"
set -eu
[ -n "$NEGIKO_PTY_SESSION" ] && [ -n "$NEGIKO_NOTIFY_TOKEN" ] || exit 10
case "$NEGIKO_NOTIFY_URL" in http://127.0.0.1:*/notify) ;; *) exit 11;; esac
stty raw -echo
read_bytes() { dd bs=1 count="$1" 2>/dev/null; }
idle() { printf '\033[2J\033[H› Ask Codex to do anything'; }
idle
[ "$(read_bytes 18)" = "$(printf '\033[200~hello\033[201~\r')" ] || exit 12
for expected in y y "$(printf '\033')"; do
    printf '\033[2J\033[H• Working (0s • esc to interrupt)'
    [ "$(read_bytes 1)" = w ] || exit 13
    printf '\033[2J\033[HWould you like to run the following command?\r\n$ echo hello\r\n› 1. Yes, proceed (y)\r\n2. No, and tell Codex what to do differently (esc)\r\nPress enter to confirm or esc to cancel'
    [ "$(read_bytes 1)" = "$expected" ] || exit 14
    idle
    [ "$(read_bytes 1)" = n ] || exit 15
done
"#.into()];
    let node = NodeHandle::new(config)?;
    let phone = pair(&node).await;
    call(&node, Local, grant(&phone)).await;
    let mut events = node.subscribe();
    let spawn: Op = serde_json::from_value(
        json!({"op":"agent.native_spawn","agent":"codex","cwd":dir.path(),"rows":24,"cols":96,"initial_prompt":"hello"}),
    )?;
    let reply = call(&node, Local, spawn).await;
    let Op::AgentNativeSpawned {
        agent_session_id,
        pty_session_id,
        ..
    } = reply
    else {
        panic!("{reply:?}")
    };
    let Op::PtyEntries { sessions } = call(&node, Local, Op::PtyList).await else {
        panic!()
    };
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].kind, PtySessionKind::AgentNative);
    assert_eq!(sessions[0].session_id, pty_session_id);
    assert_eq!(sessions[0].owner_agent_session_id, Some(agent_session_id));
    assert_eq!(
        call(&node, Hub, Op::AgentStateList).await,
        Op::AgentStates { agents: vec![] }
    );
    let key = |payload: &[u8]| {
        BinaryFrame {
            kind: FrameKind::PtyStdin,
            session_id: pty_session_id,
            payload,
        }
        .encode()
    };
    let allow = Op::AgentNativeDecide {
        agent_session_id,
        allow: true,
    };
    let mut replay = None;
    timeout(Duration::from_secs(10), async {
        let mut round = 0;
        let mut approved = false;
        let mut initial_idle = false;
        loop {
            let Packet::Control(f) = events.recv().await.unwrap() else {
                continue;
            };
            let Op::AgentStateEvent { info } = f.payload else {
                continue;
            };
            assert_eq!(info.agent_session_id, agent_session_id);
            assert_eq!(info.pty_session_id, Some(pty_session_id));
            assert_eq!(info.driver, AgentDriverMode::NativePty);
            assert_eq!(info.source, AgentStateSource::Screen);
            match info.state {
                Starting => (),
                Idle if !initial_idle => initial_idle = true,
                Working if !approved => {
                    assert!(initial_idle);
                    assert!(matches!(
                        call(&node, Local, allow.clone()).await,
                        Op::Error { .. }
                    ));
                    node.input(Local, &key(b"w")).await.unwrap();
                }
                WaitingApproval => {
                    assert!(!approved);
                    assert_eq!(
                        call(&node, Local, Op::AgentStateList).await,
                        Op::AgentStates {
                            agents: vec![info.clone()]
                        }
                    );
                    let items = pending(&node).await;
                    assert_eq!(items.len(), 1);
                    let p = &items[0];
                    assert_eq!(p.kind, "native_agent");
                    assert_eq!(p.request_id, agent_session_id.to_string());
                    assert_eq!(p.session_id, p.request_id);
                    assert!(p.detail.contains("echo hello"));
                    rejected(&node, allow.clone()).await;
                    if round == 0 {
                        assert_eq!(call(&node, Local, allow.clone()).await, Op::Ack);
                    } else {
                        if let Some(old) = replay.take() {
                            rejected(&node, old).await;
                        }
                        let valid = signed(
                            &phone,
                            p,
                            if round == 1 { "allow_once" } else { "deny" },
                            now().max(p.created_at_ms),
                        );
                        let mut tampered = valid.clone();
                        if let Op::MobileDecide { choice, .. } = &mut tampered {
                            *choice = "allow".into();
                        }
                        rejected(&node, tampered).await;
                        assert_eq!(call(&node, Hub, valid.clone()).await, Op::Ack);
                        replay = Some(valid);
                    }
                    approved = true;
                    assert!(pending(&node).await.is_empty());
                    assert!(matches!(
                        call(&node, Local, allow.clone()).await,
                        Op::Error { .. }
                    ));
                }
                Working => (),
                Idle => {
                    assert!(approved);
                    approved = false;
                    round += 1;
                    node.input(Local, &key(b"n")).await.unwrap();
                }
                Done => {
                    assert_eq!(round, 3);
                    break;
                }
                other => panic!("unexpected native state {other:?} at round {round}"),
            }
        }
        loop {
            if call(&node, Local, Op::AgentStateList).await == (Op::AgentStates { agents: vec![] })
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await?;
    assert!(pending(&node).await.is_empty());
    Ok(())
}

#[tokio::test]
async fn hub_enroll_is_idempotent_grants_high_risk_and_blocks_non_hub_or_lan() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let node = NodeHandle::new(NodeConfig {
        paths: Some(ConfigPaths::resolve(Some(dir.path().into()))?),
        ..Default::default()
    })?;
    let enroll = Op::MobileHubEnroll {
        device_name: "My iPhone".into(),
        platform: "ios".into(),
        ed25519_pubkey_b64: STANDARD.encode(signing().verifying_key().to_bytes()),
        x25519_pubkey_b64: STANDARD.encode(PublicKey::from(&secret()).as_bytes()),
    };

    // 1. Origin::Local must be rejected (Hub tunnel required)
    assert!(matches!(
        call(&node, Local, enroll.clone()).await,
        Op::Error { .. }
    ));

    // 2. Unauthenticated LAN HTTP /api/v1/mobile/claim must reject mobile.hub_enroll
    let Op::MobileState { lan_urls, .. } = call(&node, Local, enable(None)).await else {
        panic!()
    };
    let lan_base = lan_urls.last().unwrap();
    let http_resp = reqwest::Client::new()
        .post(format!("{lan_base}/api/v1/mobile/claim"))
        .json(&enroll)
        .send()
        .await?;
    assert_eq!(http_resp.status(), reqwest::StatusCode::UNAUTHORIZED);

    // 3. Origin::Hub succeeds and defaults can_approve_high_risk = true
    let Op::MobilePairClaimed {
        device_id,
        session_token,
        ..
    } = call(&node, Hub, enroll.clone()).await
    else {
        panic!("expected MobilePairClaimed")
    };
    let Op::MobileState { devices, .. } = call(&node, Local, Op::MobileStatus).await else {
        panic!()
    };
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].device_id, device_id);
    assert!(devices[0].can_approve_high_risk);

    // 4. Immediately eligible for signed MobileDecide (verify signature gate passes; only prompt missing)
    let fake_pending = PendingApprovalSummary {
        kind: "acp".into(),
        session_id: uuid::Uuid::new_v4().to_string(),
        request_id: uuid::Uuid::new_v4().to_string(),
        title: "Run".into(),
        detail: String::new(),
        options: vec![],
        created_at_ms: now(),
    };
    let Op::Error { message, .. } =
        call(&node, Hub, signed(&device_id, &fake_pending, "allow", now())).await
    else {
        panic!("expected expired prompt error, not unauthorized")
    };
    assert!(
        !message.contains("unauthorized") && !message.contains("invalid signature"),
        "enrolled device should pass auth/signature verification, got: {message}"
    );

    // 5. LAN WebSocket must also reject MobileHubEnroll
    let ws_url = format!(
        "{}/ws/mobile?token={session_token}",
        lan_base.replace("http:", "ws:")
    );
    let (mut ws, _) = connect_async(ws_url).await?;
    let key = mobile_shared_key(
        &secret(),
        &match call(&node, Local, Op::MobileStatus).await {
            Op::MobileState {
                node_x25519_pubkey_b64,
                ..
            } => node_x25519_pubkey_b64,
            _ => panic!(),
        },
    )?;
    let frame_bytes = serde_json::to_vec(&ControlFrame {
        id: "lan-enroll".into(),
        target_node_id: None,
        payload: enroll.clone(),
    })?;
    let env = encrypt_mobile_frame(&key, &device_id, &frame_bytes)?;
    ws.send(Message::Text(serde_json::to_string(&env)?.into()))
        .await?;
    let reply = timeout(Duration::from_secs(3), ws.next())
        .await?
        .unwrap()?;
    let Message::Text(reply_text) = reply else {
        panic!()
    };
    let reply_env: MobileEnvelope = serde_json::from_str(&reply_text)?;
    let plain = decrypt_mobile_frame(&key, &device_id, &reply_env)?;
    let reply_frame: ControlFrame = serde_json::from_slice(&plain)?;
    assert!(matches!(reply_frame.payload, Op::Error { .. }));

    // 6. Local operator disables can_approve_high_risk; re-enrolling via Hub keeps same device_id & preserves false
    let _ = call(
        &node,
        Local,
        Op::MobileDeviceUpdate {
            device_id: device_id.clone(),
            can_approve_high_risk: false,
        },
    )
    .await;
    let Op::MobilePairClaimed {
        device_id: second_id,
        ..
    } = call(
        &node,
        Hub,
        Op::MobileHubEnroll {
            device_name: "My iPhone Renamed".into(),
            platform: "ios".into(),
            ed25519_pubkey_b64: STANDARD.encode(signing().verifying_key().to_bytes()),
            x25519_pubkey_b64: STANDARD.encode(PublicKey::from(&secret()).as_bytes()),
        },
    )
    .await
    else {
        panic!()
    };
    assert_eq!(second_id, device_id);
    let Op::MobileState { devices, .. } = call(&node, Local, Op::MobileStatus).await else {
        panic!()
    };
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].device_name, "My iPhone Renamed");
    assert!(!devices[0].can_approve_high_risk);
    Ok(())
}

#[tokio::test]
async fn hub_enroll_dedups_same_platform_and_name_for_web() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let node = NodeHandle::new(NodeConfig {
        paths: Some(ConfigPaths::resolve(Some(dir.path().into()))?),
        ..Default::default()
    })?;
    let key1 = SigningKey::from_bytes(&[11u8; 32]);
    let key2 = SigningKey::from_bytes(&[22u8; 32]);
    let x1 = StaticSecret::from([33u8; 32]);
    let x2 = StaticSecret::from([44u8; 32]);

    let Op::MobilePairClaimed {
        device_id: first_web_id,
        ..
    } = call(
        &node,
        Hub,
        Op::MobileHubEnroll {
            device_name: "Negiko Web".into(),
            platform: "web".into(),
            ed25519_pubkey_b64: STANDARD.encode(key1.verifying_key().to_bytes()),
            x25519_pubkey_b64: STANDARD.encode(PublicKey::from(&x1).as_bytes()),
        },
    )
    .await
    else {
        panic!("expected MobilePairClaimed for first browser")
    };

    // Second browser / domain generates brand-new keypair with same ("web", "Negiko Web")
    let Op::MobilePairClaimed {
        device_id: second_web_id,
        ..
    } = call(
        &node,
        Hub,
        Op::MobileHubEnroll {
            device_name: "Negiko Web".into(),
            platform: "web".into(),
            ed25519_pubkey_b64: STANDARD.encode(key2.verifying_key().to_bytes()),
            x25519_pubkey_b64: STANDARD.encode(PublicKey::from(&x2).as_bytes()),
        },
    )
    .await
    else {
        panic!("expected MobilePairClaimed for second browser")
    };

    assert_eq!(second_web_id, first_web_id);
    let Op::MobileState { devices, .. } = call(&node, Local, Op::MobileStatus).await else {
        panic!()
    };
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].platform, "web");
    assert_eq!(devices[0].device_name, "Negiko Web");
    assert_eq!(
        devices[0].ed25519_pubkey_b64,
        STANDARD.encode(key2.verifying_key().to_bytes())
    );
    Ok(())
}
