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
            cwd: "/work".into(),
            ssh_host_id: None,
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
                response_id: None,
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
            response_id: None,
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
        response_id: None,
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
        ssh_host_id: None,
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

#[test]
fn stage2_git_worktree_mcp_web_rules_and_subagent_contracts_roundtrip() {
    let s = Uuid::from_u128(123);
    for payload in [
        json!({"op":"local.git_diff","cwd":"/work","path":"a.rs","staged":true,"base_ref":"main"}),
        json!({"op":"local.git_diff_preview","path":"a.rs","unified_diff":"+x","truncated":false}),
        json!({"op":"local.git_stage","cwd":"/work","paths":["a.rs"],"stage":true}),
        json!({"op":"local.git_commit","cwd":"/work","message":"feat: init"}),
        json!({"op":"local.git_committed","commit_hash":"abc1234","summary":"feat: init"}),
        json!({"op":"local.git_branches","cwd":"/work"}),
        json!({"op":"local.git_branch_list","current":"main","branches":["main"],"worktrees":[{"path":"/work","branch":"main","head":"abc","is_main":true,"is_managed":false}]}),
        json!({"op":"local.git_checkout","cwd":"/work","branch":"feat","create":true}),
        json!({"op":"local.worktree_create","cwd":"/work","name":"task-1","base_ref":null}),
        json!({"op":"local.worktree_created","worktree":{"path":"/work/.negiko/worktrees/task-1","branch":"negiko/task-1","head":"abc","is_main":false,"is_managed":true}}),
        json!({"op":"local.worktree_merge","cwd":"/work","worktree_path":"/work/.negiko/worktrees/task-1","remove_after":true}),
        json!({"op":"local.worktree_merged","commit_hash":"def5678","removed":true}),
        json!({"op":"local.worktree_remove","cwd":"/work","worktree_path":"/work/.negiko/worktrees/task-1","force":false}),
        json!({"op":"local.fs_save","path":"/work/a.rs","content":"hi","expected_sha256":null}),
        json!({"op":"local.fs_saved","sha256":"deadbeef"}),
        json!({"op":"local.fs_rename","from_path":"/work/a.rs","to_path":"/work/b.rs"}),
        json!({"op":"local.fs_delete","path":"/work/b.rs"}),
        json!({"op":"local.workspace_rules","workspace":"/work"}),
        json!({"op":"local.workspace_rules_loaded","files":["AGENTS.md"],"combined_prompt":"# AGENTS.md\n\nRule\n"}),
        json!({"op":"local.web_fetch","url":"https://example.com"}),
        json!({"op":"local.web_fetched","url":"https://example.com","title":"Example","content":"Hello","truncated":false}),
        json!({"op":"local.web_search","query":"rust","max_results":5}),
        json!({"op":"local.web_search_results","results":[{"title":"Rust","url":"https://rust-lang.org","snippet":"Fast"}]}),
        json!({"op":"local.mcp_upsert","server":{"id":"s1","label":"Stdio","enabled":true,"transport":{"type":"stdio","command":"mcp","args":[],"env":{}}}}),
        json!({"op":"local.mcp_remove","server_id":"s1"}),
        json!({"op":"local.mcp_tools_list","server_id":"s1"}),
        json!({"op":"local.mcp_tools","tools":[{"server_id":"s1","name":"ping","description":"Ping","input_schema":{"type":"object"}}]}),
        json!({"op":"local.mcp_tool_call","server_id":"s1","tool_name":"ping","arguments":{"text":"hi"}}),
        json!({"op":"local.mcp_tool_result","content":"pong","is_error":false}),
        json!({"op":"subagent.spawn","parent_session_id":"p1","agent":"pi","cwd":"/work","prompt":"do it","isolate_worktree":true,"worktree_name":"w1"}),
        json!({"op":"subagent.spawned","child_session_id":s,"driver":"pi_rpc","external_session_id":"s.jsonl","cwd":"/work/.negiko/worktrees/w1","worktree_path":"/work/.negiko/worktrees/w1","branch":"negiko/w1"}),
        json!({"op":"subagent.completed","report":{"child_session_id":s,"parent_session_id":"p1","agent":"pi","cwd":"/work/.negiko/worktrees/w1","worktree_path":"/work/.negiko/worktrees/w1","branch":"negiko/w1","status":"end_turn","summary_text":"done","changed_files":["a.rs"],"usage":null,"duration_ms":42}}),
        json!({"op":"monitor.query","include_disk":true}),
        json!({"op":"monitor.query","ssh_host_id":"gpu-box","include_disk":false}),
        json!({"op":"monitor.snapshot","cpu_percent":37.5,"cores":8,"mem_used_bytes":4096,"mem_total_bytes":8192,"disk_used_bytes":1000,"disk_total_bytes":2000,"disk_mount":"/","net_down_bps":12000,"net_up_bps":4000,"top_processes":[{"pid":42,"name":"cargo","cpu_percent":24.0,"memory_bytes":512}],"latency_ms":18,"sampled_at_ms":1700000000000i64}),
    ] {
        roundtrip(payload);
    }
}
