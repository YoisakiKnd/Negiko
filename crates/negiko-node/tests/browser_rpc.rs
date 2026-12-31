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
    let mut bus = node.subscribe();
    let open = Op::BrowserOpen {
        url,
        allow_private_network: true,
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
        matches!(call(&node,Origin::Local,Op::SessionTokenSavingsQuery{session_id}).await,Op::TokenSavingsState{snapshot} if snapshot.saved_tool_tokens>0)
    );
    assert!(matches!(
        call(&node, Origin::Local, Op::BrowserClose { session_id }).await,
        Op::BrowserSessionOutput { .. }
    ));
    http.abort();
    Ok(())
}
