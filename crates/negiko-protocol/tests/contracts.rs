use negiko_protocol::{UnifiedEvent::*, *};
use serde_json::{Value, json};
use uuid::Uuid;

#[test]
fn public_projection_is_an_allowlist_and_diagnostics_are_redacted() {
    let profile:ProviderProfile=serde_json::from_value(json!({
        "id":"p","name":"Production","scope":"shared","protocol":"openai_responses",
        "base_url":"https://internal.invalid/v1","api_key":"secret1","extra_headers":{"X-Credential":"secret2"},
        "owner_user_id":"admin","daily_requests_per_user":20,"models":[{"id":"m","supports_tools":true}]
    })).unwrap();
    assert_eq!(profile.api_key.as_deref(), Some("secret1"));
    assert_eq!(profile.auth_style, AnthropicAuthStyle::XApiKey);
    assert!(!format!("{profile:?}").contains("secret"));
    let public = serde_json::to_value(PublicProviderInfo::from(&profile)).unwrap();
    assert!(!public.to_string().contains("secret"));
    assert!(public.get("api_key").is_none());
    assert!(public.get("extra_headers").is_none());
    assert_eq!(
        public,
        json!({
            "provider_id":"p","display_name":"Production","protocol":"openai_responses","badge":"shared",
            "models":[{"id":"m","display_name":null,"supports_tools":true,"supports_vision":false,"supports_reasoning":false,"context_window":null}]
        })
    );
}

#[test]
fn local_provider_persists_credentials_in_json_and_toml() {
    let mut profile: ProviderProfile = serde_json::from_value(json!({
        "provider_id":"personal", "display_name":"Home", "scope":"local",
        "protocol":"anthropic_messages", "base_url":"https://local.invalid/v1",
        "api_key":"secret1", "extra_headers":{"X-Token":"secret2","X-Project":"home"}
    }))
    .unwrap();
    for has_secrets in [true, false] {
        if !has_secrets {
            profile.api_key = None;
            profile.extra_headers.clear();
        }
        let json = serde_json::to_value(&profile).unwrap();
        assert_eq!(json.get("api_key").is_some(), has_secrets);
        assert_eq!(json.get("extra_headers").is_some(), has_secrets);
        assert_eq!(
            serde_json::from_value::<ProviderProfile>(json).unwrap(),
            profile
        );
        let toml = toml::to_string(&profile).unwrap();
        assert_eq!(toml::from_str::<ProviderProfile>(&toml).unwrap(), profile);
    }
}

#[test]
fn hub_presence_and_bot_stream_share_the_untargeted_envelope() {
    let thread_id = Uuid::from_u128(73);
    let node = json!({
        "node_id":"n", "display_name":"Mac", "os_info":"macOS", "online":true,
        "security_mode":"prompt_high_risk", "agents":["codex"], "recipes":["check"],
        "allowed_roots":["/work"]
    });
    let mut offline = node.clone();
    offline["node_id"] = json!("n2");
    offline["online"] = json!(false);
    for payload in [
        json!({"op":"node.list"}),
        json!({"op":"node.presence","nodes":[]}),
        json!({"op":"node.presence","nodes":[node,offline]}),
        json!({"op":"bot.turn_start", "thread_id":thread_id, "provider_id":"p", "model":"m",
               "max_output_tokens":2048, "parse_think_tags":true,
               "messages":[{"id":Uuid::from_u128(1),"role":"user","created_at_ms":1,
                            "model_tag":null,"blocks":[{"type":"text","text":"Hello"}]}]}),
        json!({"op":"bot.event","thread_id":thread_id,"event":{"kind":"text_delta","text":"Hi"}}),
        json!({"op":"bot.turn_cancel","thread_id":thread_id}),
    ] {
        let wire = json!({"id":"req_1","payload":payload});
        let frame: ControlFrame = serde_json::from_value(wire.clone()).unwrap();
        assert!(frame.target_node_id.is_none());
        assert_eq!(serde_json::to_value(frame).unwrap(), wire);
    }
}

fn roundtrip(payload: Value) -> ControlFrame {
    let wire = json!({"id":"req_01J","target_node_id":"node_macbook_pro","payload":payload});
    let frame: ControlFrame = serde_json::from_value(wire.clone()).unwrap();
    assert_eq!(serde_json::to_value(&frame).unwrap(), wire);
    frame
}

#[test]
fn exact_dispatch_envelope_and_unknown_ops_fail_closed() {
    let frame = roundtrip(json!({"op":"acp.spawn","agent":"codex","cwd":"/work"}));
    assert_eq!(
        frame.payload,
        ControlOp::AcpSpawn {
            agent: "codex".into(),
            resume_session: None,
            cwd: "/work".into()
        }
    );
    assert_eq!(SecurityMode::default(), SecurityMode::PromptHighRisk);
    for payload in [
        json!({"op":"node.policy","security_mode":"unsafe"}),
        json!({"op":"acp.spawn","agent":"codex","cwd":"/work","arbitrary":true}),
        json!({"op":"pty.close","session_id":"not-a-uuid"}),
        json!({"op":"local.shell","cmd":"unknown"}),
        json!({"op":"local.run_recipe","cwd":"/work"}),
    ] {
        assert!(serde_json::from_value::<ControlOp>(payload).is_err());
    }
}

#[test]
fn bidirectional_control_operations_are_typed_and_flat() {
    let s = Uuid::from_u128(17);
    for payload in [
        json!({"op":"node.hello","node_id":"n","display_name":"Mac","os_info":"macOS","version":1,"security_mode":"prompt_high_risk","agents":["codex"],"recipes":["check"],"allowed_roots":["/work"]}),
        json!({"op":"node.welcome","node_id":"n","version":1,"heartbeat_ms":4000}),
        json!({"op":"node.policy","security_mode":"local_only"}),
        json!({"op":"node.policy","security_mode":"full_trust"}),
        json!({"op":"node.ping","timestamp_ms":1}),
        json!({"op":"node.pong","timestamp_ms":1}),
        json!({"op":"acp.spawned","session_id":s}),
        json!({"op":"acp.prompt","session_id":s,"blocks":[{"type":"text","text":"task"}]}),
        json!({"op":"acp.cancel","session_id":s}),
        json!({"op":"acp.decide","session_id":s,"request_id":"r","chosen_option_id":"once"}),
        json!({"op":"acp.closed","session_id":s,"reason":"bye"}),
        json!({"op":"pty.open","cwd":"/work","program":"zsh","args":[],"rows":10,"cols":20}),
        json!({"op":"pty.opened","session_id":s}),
        json!({"op":"pty.resize","session_id":s,"rows":24,"cols":80}),
        json!({"op":"pty.snapshot_request","session_id":s}),
        json!({"op":"pty.close","session_id":s}),
        json!({"op":"pty.closed","session_id":s,"exit_code":0}),
        json!({"op":"local.open_app","app":"code","target":"main.rs","line":3,"column":2}),
        json!({"op":"local.fs_tree","path":"."}),
        json!({"op":"local.fs_entries","entries":[{"name":"a","is_dir":false,"size_bytes":2}]}),
        json!({"op":"local.fs_read","path":"a","max_bytes":1024}),
        json!({"op":"local.fs_content","content":"hi","truncated":false}),
        json!({"op":"local.git_status","cwd":"."}),
        json!({"op":"local.git_state","branch":"main","worktrees":["."],"changes":[{"path":"a","original_path":null,"index_status":"M","worktree_status":" "}]}),
        json!({"op":"local.run_recipe","recipe_id":"check","cwd":"."}),
        json!({"op":"local.recipe_started","run_id":s,"pty_session_id":null}),
        json!({"op":"local.recipe_finished","run_id":s,"exit_code":0,"output":"done"}),
        json!({"op":"ack"}),
        json!({"op":"error","code":"blocked","message":"local only"}),
    ] {
        roundtrip(payload);
    }
}

#[test]
fn every_event_roundtrips_in_acp_envelope() {
    let s = Uuid::from_u128(5);
    for event in [
        json!({"kind":"turn_started","turn_id":s,"provider_or_agent":"local"}),
        json!({"kind":"text_delta","text":"hi"}),
        json!({"kind":"thinking_delta","text":"plan","signature_delta":"sign"}),
        json!({"kind":"tool_call_started","call_id":"a","name":"write","title":null}),
        json!({"kind":"tool_call_args_delta","call_id":"a","args_chunk":"{}"}),
        json!({"kind":"tool_call_status","call_id":"a","status":"running","output_preview":null,"locations":[{"path":"x","line":3,"column":1}]}),
        json!({"kind":"diff_generated","call_id":"a","path":"x","unified_diff":"+x"}),
        json!({"kind":"permission_required","request_id":"r","session_id":s,"title":"edit","detail":"file","options":[
            {"id":"1","label":"once","kind":"allow_once"},{"id":"2","label":"session","kind":"allow_session"},{"id":"3","label":"no","kind":"deny"}]}),
        json!({"kind":"permission_resolved","request_id":"r","chosen_option_id":"3","decided_by":"local"}),
        json!({"kind":"turn_completed","usage":null,"stop_reason":"cancelled"}),
        json!({"kind":"error","code":"aborted","message":"cancelled"}),
    ] {
        roundtrip(json!({"op":"acp.event","session_id":s,"event":event}));
    }
}

fn start() -> TurnAggregator {
    let mut turn = TurnAggregator::new(1, None);
    turn.push(&TurnStarted {
        turn_id: Uuid::from_u128(1),
        provider_or_agent: "local".into(),
    })
    .unwrap();
    turn
}

#[test]
fn incomplete_failed_or_inconsistent_turns_cannot_be_saved() {
    assert_eq!(start().finish(), Err(TurnError::Incomplete));
    for event in [
        Error {
            code: "rate".into(),
            message: "busy".into(),
        },
        ToolCallArgsDelta {
            call_id: "missing".into(),
            args_chunk: "{}".into(),
        },
        TurnStarted {
            turn_id: Uuid::nil(),
            provider_or_agent: "second".into(),
        },
    ] {
        let mut turn = start();
        assert!(turn.push(&event).is_err());
        assert!(
            turn.push(&TurnCompleted {
                usage: None,
                stop_reason: "stop".into()
            })
            .is_err()
        );
        assert_eq!(turn.finish(), Err(TurnError::Incomplete));
    }
}

#[test]
fn independent_signed_blocks_and_private_data_do_not_escape_into_dispatch() {
    let mut turn = start();
    for event in [
        ThinkingDelta {
            text: "private1".into(),
            signature_delta: Some("s1".into()),
        },
        ThinkingDelta {
            text: "private2".into(),
            signature_delta: Some("s2".into()),
        },
        TextDelta {
            text: "Build".into(),
        },
        TextDelta { text: " it".into() },
        ToolCallStarted {
            call_id: "tool1".into(),
            name: "test".into(),
            title: None,
        },
        TurnCompleted {
            usage: None,
            stop_reason: "tool_use".into(),
        },
    ] {
        turn.push(&event).unwrap();
    }
    let msg = turn.finish().unwrap();
    assert_eq!(msg.blocks.len(), 4);
    let thread = CanonicalThread {
        id: Uuid::nil(),
        title: "Plan".into(),
        messages: vec![
            msg.clone(),
            CanonicalMessage {
                role: Role::Tool,
                blocks: vec![ContentBlock::ToolResult {
                    call_id: "tool1".into(),
                    content: "ok\nline".into(),
                    is_error: false,
                }],
                ..msg.clone()
            },
            CanonicalMessage {
                role: Role::User,
                blocks: vec![ContentBlock::Image {
                    mime_type: "image/png".into(),
                    data_base64: "private3".into(),
                }],
                ..msg
            },
        ],
    };
    let decoded: CanonicalThread =
        serde_json::from_slice(&serde_json::to_vec(&thread).unwrap()).unwrap();
    assert_eq!(thread, decoded);
    let brief = build_dispatch_brief(&thread, Some("  Check it  "));
    for expected in [
        "Plan",
        "Assistant",
        "Build it",
        "Call tool1: test {}",
        "Result tool1",
        "ok\n> line",
        "image/png",
        "Check it",
    ] {
        assert!(brief.contains(expected));
    }
    for excluded in ["s1", "s2", "private"] {
        assert!(!brief.contains(excluded));
    }
    assert!(!build_dispatch_brief(&thread, None).contains("User instructions"));
}

#[test]
fn stage1_cli_controls_and_studio_records_roundtrip_and_bound_size() {
    let s = Uuid::from_u128(99);
    for payload in [
        json!({"op":"acp.spawn","agent":"pi","cwd":"/work","resume_session":"/tmp/s.jsonl"}),
        json!({"op":"acp.spawned","session_id":s,"driver":"pi_rpc","external_session_id":"/tmp/s.jsonl"}),
        json!({"op":"acp.prompt","session_id":s,"blocks":[{"type":"text","text":"steer"}],"delivery":"steer"}),
        json!({"op":"acp.set_mode","session_id":s,"mode_id":"architect"}),
        json!({"op":"acp.set_model","session_id":s,"model_id":"gpt-5.4","provider":"openai"}),
        json!({"op":"acp.set_thinking","session_id":s,"level":"xhigh"}),
        json!({"op":"acp.set_config","session_id":s,"option_id":"model","value_id":"beta-2"}),
        json!({"op":"acp.compact","session_id":s,"instructions":"focus on diffs"}),
        json!({"op":"local.studio_sessions_list"}),
        json!({"op":"local.studio_session_get","id":"sess_1"}),
        json!({"op":"local.studio_session_delete","id":"sess_1"}),
    ] {
        roundtrip(payload);
    }

    // SessionState and PlanUpdated are tolerated by TurnAggregator at any point.
    let mut turn = TurnAggregator::new(10, Some("pi".into()));
    turn.push(&SessionState {
        state: Box::new(CliSessionState {
            driver: AgentDriver::PiRpc,
            external_session_id: Some("/tmp/s.jsonl".into()),
            ..Default::default()
        }),
    })
    .unwrap();
    turn.push(&TurnStarted {
        turn_id: s,
        provider_or_agent: "pi".into(),
    })
    .unwrap();
    turn.push(&PlanUpdated {
        entries: vec![PlanItem {
            content: "Step 1".into(),
            priority: "high".into(),
            status: "completed".into(),
        }],
    })
    .unwrap();
    turn.push(&TextDelta { text: "ok".into() }).unwrap();
    turn.push(&TurnCompleted {
        usage: None,
        stop_reason: "end_turn".into(),
    })
    .unwrap();
    assert_eq!(turn.finish().unwrap().blocks.len(), 1);

    // StudioSessionRecord::into_parts enforces valid IDs, keeps <= 200 turns / 1 MiB,
    // and rejects a single oversized turn.
    let mut record = StudioSessionRecord {
        id: "../escape".into(),
        node_id: "local".into(),
        cwd: "/work".into(),
        worktree_path: None,
        agent_or_program: "pi".into(),
        kind: StudioKind::Acp,
        driver: Some(AgentDriver::PiRpc),
        external_session_id: Some("/tmp/s.jsonl".into()),
        parent_id: None,
        recipe_id: None,
        title: "Session".into(),
        renamed: false,
        created_at_ms: 1,
        updated_at_ms: 2,
        closed_reason: None,
        turns: vec![],
    };
    assert!(record.clone().into_parts().is_err());

    record.id = "sess-ok_1".into();
    record.turns = (0..250)
        .map(|i| SavedStudioTurn {
            prompt: format!("prompt {i}"),
            text: format!("reply {i}"),
            ..Default::default()
        })
        .collect();
    let (summary, turns) = record.clone().into_parts().unwrap();
    assert!(summary.turns.is_empty());
    assert_eq!(turns.len(), 200);
    assert_eq!(turns[0].prompt, "prompt 50");
    assert_eq!(turns[199].prompt, "prompt 249");

    record.turns = vec![SavedStudioTurn {
        prompt: "huge".into(),
        text: "x".repeat(StudioSessionRecord::MAX_BYTES),
        ..Default::default()
    }];
    assert!(record.into_parts().is_err());
}
