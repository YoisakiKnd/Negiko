use negiko_node::{NodeHandle, Origin, Packet, config::NodeConfig};
use negiko_protocol::{BrowserGate, BrowserStep, ControlFrame, ControlOp as Op, UnifiedEvent};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use uuid::Uuid;
async fn call(n: &NodeHandle, origin: Origin, payload: Op) -> Op {
    let frame = ControlFrame {
        id: "rpc".into(),
        target_node_id: None,
        payload,
    };
    let Packet::Control(reply) = n.request(origin, frame).await else {
        panic!()
    };
    reply.payload
}
#[tokio::test]
async fn browser_approval_is_local_single_use_and_accounted() -> anyhow::Result<()> {
    if negiko_browser::discover().is_none() {
        return Ok(());
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    let url = format!("http://{}", listener.local_addr()?);
    let http = tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut buf = [0; 8192];
                let _ = client.read(&mut buf).await;
                let _=client.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<title>Store</title><button onclick=\"this.innerText='Done'\">Confirm Purchase</button>").await;
            });
        }
    });
    let node = NodeHandle::new(NodeConfig::default())?;
    let settings = negiko_protocol::BrowserEngineConfig {
        allowed_local_ports: vec![port],
        ..Default::default()
    };
    assert!(matches!(
        call(
            &node,
            Origin::Local,
            Op::BrowserConfigSet { config: settings }
        )
        .await,
        Op::BrowserConfigState { .. }
    ));
    let mut bus = node.subscribe();
    let open = Op::BrowserOpen {
        url,
        allow_private_network: false,
        headless: true,
    };
    let Op::BrowserSessionOutput { session_id, output } = call(&node, Origin::Local, open).await
    else {
        panic!("open failed")
    };
    assert!(output.text.contains("Confirm Purchase"));
    let target_ref = output
        .text
        .lines()
        .find(|s| s.contains("Confirm Purchase"))
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap()
        .into();
    let step = BrowserStep::Click {
        target_ref,
        double: false,
    };
    let request = Op::BrowserAct {
        session_id,
        step,
        full: false,
    };
    let Op::BrowserSessionOutput { output, .. } = call(&node, Origin::Local, request.clone()).await
    else {
        panic!()
    };
    assert!(matches!(
        output.gate,
        Some(BrowserGate::ApprovalRequired { .. })
    ));
    let Packet::Control(f) =
        tokio::time::timeout(std::time::Duration::from_secs(2), bus.recv()).await??
    else {
        panic!()
    };
    let Op::BotEvent {
        event: UnifiedEvent::PermissionRequired { request_id, .. },
        ..
    } = f.payload
    else {
        panic!()
    };
    let approval = Op::BrowserDecide {
        session_id,
        request_id: Uuid::parse_str(&request_id)?,
        allow: true,
    };
    assert!(matches!(
        call(&node, Origin::Hub, approval.clone()).await,
        Op::Error { .. }
    ));
    assert_eq!(call(&node, Origin::Local, approval.clone()).await, Op::Ack);
    assert!(matches!(
        call(&node, Origin::Local, approval).await,
        Op::Error { .. }
    ));
    assert!(
        matches!(call(&node,Origin::Local,request).await,Op::BrowserSessionOutput{output,..} if output.text.contains("Done"))
    );
    assert!(
        matches!(call(&node,Origin::Local,Op::SessionTokenSavingsQuery{session_id}).await,Op::TokenSavingsState{snapshot} if snapshot.saved_tool_tokens>0 && snapshot.by_source[0].source=="browser_snapshot")
    );
    assert!(matches!(
        call(&node, Origin::Local, Op::BrowserClose { session_id }).await,
        Op::BrowserSessionOutput { .. }
    ));
    http.abort();
    Ok(())
}

#[tokio::test]
async fn config_persists_without_exposing_relay_or_launch_to_hub() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let cfg = NodeConfig {
        security_mode: negiko_protocol::SecurityMode::FullTrust,
        paths: Some(negiko_node::config::ConfigPaths::resolve(Some(
            dir.path().join("node.toml"),
        ))?),
        ..Default::default()
    };
    let node = NodeHandle::new(cfg.clone())?;
    let settings = negiko_protocol::BrowserEngineConfig {
        allowed_local_ports: vec![5173, 3000],
        webp_quality: 70,
        ..Default::default()
    };
    let set = Op::BrowserConfigSet {
        config: settings.clone(),
    };
    for op in [
        set.clone(),
        Op::BrowserRelayToken,
        Op::BrowserRelayRotateToken,
        Op::BrowserRelayLaunch,
        Op::BrowserRelayExport,
    ] {
        assert!(matches!(
            call(&node, Origin::Hub, op).await,
            Op::Error { .. }
        ));
    }
    let Op::BrowserConfigState { config, relay } = call(&node, Origin::Local, set).await else {
        panic!()
    };
    assert_eq!(config, settings);
    assert_ne!(relay.relay_port, 0);
    let Op::BrowserRelayTokenValue { token } =
        call(&node, Origin::Local, Op::BrowserRelayToken).await
    else {
        panic!()
    };
    assert!(!relay.auth_token_preview.contains(&token));
    assert!(!std::fs::read_to_string(dir.path().join("browser_config.json"))?.contains(&token));
    let node = NodeHandle::new(cfg)?;
    assert!(
        matches!(call(&node,Origin::Local,Op::BrowserConfigGet).await,Op::BrowserConfigState{config,..} if config==settings)
    );
    Ok(())
}

#[tokio::test]
async fn lab_is_pure_and_reset_clears_persisted_counters() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let ledger = negiko_toksave::TokenSavingsLedger::default();
    ledger.record_source("read_file", 100, 10, true, 57);
    negiko_node::savings::append(dir.path(), ledger.snapshot())?;
    let node = NodeHandle::new(NodeConfig {
        paths: Some(negiko_node::config::ConfigPaths::resolve(Some(
            dir.path().join("node.toml"),
        ))?),
        ..Default::default()
    })?;
    for (kind, target, content) in [
        ("cli", "cargo test", "test foobar ... ok\n".repeat(200)),
        (
            "file",
            "foo.rs",
            format!("fn foo() {{\n{}}}", "    let _ = 12;\n".repeat(500)),
        ),
        (
            "diff",
            "foo",
            format!(
                "diff --git a/Cargo.lock b/Cargo.lock\n@@ 1,2 @@\n{}",
                "+generated\n".repeat(200)
            ),
        ),
    ] {
        let op = Op::TokenPreviewCompress {
            kind: kind.into(),
            target: target.into(),
            content,
            budget_tokens: Some(256),
        };
        let Op::TokenPreviewCompressed {
            compressed,
            raw_tokens,
            compressed_tokens,
            saved_tokens,
            ..
        } = call(&node, Origin::Local, op).await
        else {
            panic!()
        };
        assert!(compressed.contains("toksave"), "{kind}");
        assert!(saved_tokens > 0);
        assert_eq!(saved_tokens, raw_tokens - compressed_tokens);
    }
    assert!(matches!(
        call(&node, Origin::Hub, Op::TokenSavingsReset).await,
        Op::Error { .. }
    ));
    assert!(
        matches!(call(&node,Origin::Local,Op::TokenSavingsQuery).await,Op::TokenSavingsState{snapshot} if snapshot==ledger.snapshot())
    );
    assert!(
        matches!(call(&node,Origin::Local,Op::TokenSavingsReset).await,Op::TokenSavingsState{snapshot} if snapshot==Default::default())
    );
    assert_eq!(
        negiko_node::savings::cumulative(dir.path())?,
        Default::default()
    );
    Ok(())
}
