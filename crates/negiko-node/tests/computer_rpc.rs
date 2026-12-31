use negiko_node::{NodeHandle, Origin, Packet, config::NodeConfig};
use negiko_protocol::{ComputerGate, ControlFrame, ControlOp as Op, SecurityMode};
use serde_json::json;
use uuid::Uuid;
async fn request(n: &NodeHandle, origin: Origin, op: Op) -> Op {
    let frame = ControlFrame {
        id: "rpc".into(),
        target_node_id: None,
        payload: op,
    };
    let wire = serde_json::to_string(&frame).unwrap();
    let Packet::Control(reply) = n
        .request(origin, serde_json::from_str(&wire).unwrap())
        .await
    else {
        panic!()
    };
    reply.payload
}
#[tokio::test]
async fn computer_local_sovereignty_and_tool_allowlist() {
    let n = NodeHandle::new(NodeConfig::default()).unwrap();
    let session_id = Uuid::new_v4();
    let decide = Op::ComputerDecide {
        session_id,
        request_id: Uuid::new_v4(),
        allow: true,
    };
    let bot = |name: &str| Op::BotComputerToolCall {
        thread_id: Uuid::new_v4(),
        name: name.into(),
        arguments: json!({}),
    };
    let snap = Op::ComputerSnapshot {
        pid: std::process::id(),
        window_id: 3,
        full: false,
    };
    for security_mode in [SecurityMode::LocalOnly, SecurityMode::PromptHighRisk] {
        assert_eq!(
            request(&n, Origin::Local, Op::NodePolicy { security_mode }).await,
            Op::Ack
        );
        for op in [
            Op::ComputerDoctor,
            Op::ComputerListApps,
            snap.clone(),
            bot("computer_doctor"),
            decide.clone(),
            Op::ComputerScreenshot {
                session_id,
                target_ref: None,
                roi: None,
            },
            Op::ComputerBatch {
                session_id,
                steps: vec![],
                full: false,
            },
        ] {
            assert!(matches!(
                request(&n, Origin::Hub, op).await,
                Op::Error { .. }
            ));
        }
    }
    assert!(
        matches!(request(&n,Origin::Local,snap).await,Op::ComputerOutput{output,session_id:None} if matches!(output.gate,Some(ComputerGate::TargetDenied{..})))
    );
    assert_eq!(
        request(
            &n,
            Origin::Local,
            Op::NodePolicy {
                security_mode: SecurityMode::FullTrust
            }
        )
        .await,
        Op::Ack
    );
    for op in [Op::ComputerDoctor, bot("computer_doctor")] {
        assert!(
            matches!(request(&n,Origin::Hub,op).await,Op::ComputerOutput{output,..} if output.doctor.is_some())
        );
    }
    assert!(
        matches!(request(&n,Origin::Hub,decide).await,Op::Error{message,..} if message.contains("local only"))
    );
    assert!(
        matches!(request(&n,Origin::Local,bot("computer_decide")).await,Op::Error{message,..} if message.contains("unknown computer tool"))
    );
}

#[tokio::test]
async fn persisted_approvals_are_local_even_in_full_trust() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let cfg = NodeConfig {
        security_mode: SecurityMode::FullTrust,
        paths: Some(negiko_node::config::ConfigPaths::resolve(Some(
            dir.path().join("node.toml"),
        ))?),
        ..Default::default()
    };
    let node = NodeHandle::new(cfg.clone())?;
    let grant = |id: &str| Op::ComputerApprovalGrant {
        bundle_id: id.into(),
        app_name: "Notes".into(),
    };
    let revoke = Op::ComputerApprovalRevoke {
        bundle_id: "org.example.notes".into(),
    };
    let quick = Op::ComputerCaptureWindowQuick {
        pid: std::process::id(),
        window_id: 3,
    };
    let settings = Op::ComputerConfigSet {
        config: negiko_protocol::ComputerEngineConfig {
            action_logging: false,
            ..Default::default()
        },
    };
    for op in [
        grant("org.example.notes"),
        revoke.clone(),
        Op::ComputerOpenPrivacy {
            pane: "accessibility".into(),
        },
        settings.clone(),
        quick.clone(),
        Op::ComputerActionLogQuery,
    ] {
        assert!(matches!(
            request(&node, Origin::Hub, op).await,
            Op::Error { .. }
        ));
    }
    for id in [
        "com.apple.Terminal",
        "com.apple.systempreferences",
        "com.apple.KeychainAccess",
        "app.Negiko",
    ] {
        assert!(matches!(
            request(&node, Origin::Local, grant(id)).await,
            Op::Error { .. }
        ));
    }
    assert!(
        matches!(request(&node,Origin::Local,quick).await,Op::ComputerOutput{output,..} if matches!(output.gate,Some(ComputerGate::TargetDenied{..})))
    );
    assert!(
        matches!(request(&node,Origin::Local,settings).await,Op::ComputerConfigState{config,..} if !config.action_logging)
    );
    assert!(
        matches!(request(&node,Origin::Local,grant("org.example.notes")).await,Op::ComputerConfigState{approvals,..} if approvals.len()==1)
    );
    let node = NodeHandle::new(cfg)?;
    assert!(
        matches!(request(&node,Origin::Local,Op::ComputerConfigGet).await,Op::ComputerConfigState{config,approvals} if !config.action_logging && approvals[0].app_name=="Notes")
    );
    assert!(
        matches!(request(&node,Origin::Local,revoke).await,Op::ComputerConfigState{approvals,..} if approvals.is_empty())
    );
    Ok(())
}
