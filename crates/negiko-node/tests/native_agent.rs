// Phase B1: compile the standalone modules without registering them in the node.
#[path = "../src/native_agent/mod.rs"]
pub mod native_agent;
pub use negiko_node::config;

use native_agent::{
    RunState::*,
    Source, Tracker, catalog,
    notify::{HookState, Listener, Notice, inject_hooks},
    observer::{Observer, Signal},
    recognizers::Rules,
};
use std::time::{Duration, Instant};
use uuid::Uuid;

#[tokio::test]
async fn notify_auth_is_per_session_and_state_is_checked() {
    let id = Uuid::new_v4();
    let mut listener = Listener::bind(id).await.unwrap();
    let other = Listener::bind(Uuid::new_v4()).await.unwrap();
    let url = &listener.env["NEGIKO_NOTIFY_URL"];
    assert!(url.starts_with("http://127.0.0.1:") && url.ends_with("/notify"));
    assert_eq!(listener.env["NEGIKO_PTY_SESSION"], id.to_string());
    let token = &listener.env["NEGIKO_NOTIFY_TOKEN"];
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let post = |token: &str, state: &str| {
        client
            .post(url)
            .bearer_auth(token)
            .json(&serde_json::json!({"state":state,"message":"test"}))
    };
    for wrong in ["", "wrong", &other.env["NEGIKO_NOTIFY_TOKEN"]] {
        assert_eq!(post(wrong, "idle").send().await.unwrap().status(), 401);
    }
    assert_eq!(
        post(token, "idle")
            .header("x-negiko-pty-session", "other")
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(post(token, "approve").send().await.unwrap().status(), 422);
    assert_eq!(client.get(url).send().await.unwrap().status(), 405);
    assert!(listener.notices.try_recv().is_err());
    for (s, expected) in [
        ("working", HookState::Working),
        ("waiting_approval", HookState::WaitingApproval),
        ("idle", HookState::Idle),
        ("done", HookState::Done),
    ] {
        assert_eq!(post(token, s).send().await.unwrap().status(), 204);
        let event = listener.notices.try_recv().unwrap();
        assert_eq!(event.state, expected);
        assert_eq!(event.message.as_deref(), Some("test"));
    }
}

#[tokio::test]
async fn invocation_only_hook_injection() {
    let definitions = catalog::definitions([]);
    assert!(!definitions["gemini"].default_native());
    let exe = "/tmp/bin with 'quote/negikod";
    for agent in ["claude", "codex"] {
        let tui = &definitions[agent];
        assert!(tui.default_native());
        let (mut args, listener) = tui.prepare(Uuid::new_v4(), false, exe).await.unwrap();
        assert!(
            !args
                .join(" ")
                .contains(&listener.unwrap().env["NEGIKO_NOTIFY_TOKEN"])
        );
        assert_eq!(args.len(), 2);
        if agent == "claude" {
            assert_eq!(args[0], "--settings");
            let settings: serde_json::Value = serde_json::from_str(&args[1]).unwrap();
            let command = settings["hooks"]["PermissionRequest"][0]["hooks"][0]["command"]
                .as_str()
                .unwrap();
            assert!(command.ends_with("notify --state waiting_approval"));
            assert!(command.contains("'\\''"));
            assert!(!command.contains("allow"));
        } else {
            assert_eq!(args[0], "-c");
            let override_config: toml::Table = toml::from_str(&args[1]).unwrap();
            assert_eq!(
                override_config["notify"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap())
                    .collect::<Vec<_>>(),
                [exe, "notify", "--state", "idle"]
            );
        }
        inject_hooks(agent, &mut args, exe);
        assert_eq!(args.len(), 2);
        let (remote_args, listener) = tui.prepare(Uuid::new_v4(), true, exe).await.unwrap();
        assert!(remote_args.is_empty() && listener.is_none());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn catalog_probes_path_overrides_and_timeout() {
    use std::{fs, os::unix::fs::PermissionsExt};
    let dir = tempfile::tempdir().unwrap();
    let stub = |name: &str, body: &str| {
        let path = dir.path().join(name);
        fs::write(
            &path,
            format!("#!/bin/sh\n[ \"$1\" = --version ] || exit 1\n{body}\n"),
        )
        .unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    };
    stub("claude", "echo '2.1.1 (Claude Code)'");
    stub("my codex", "echo 'codex-cli 0.157.1' >&2");
    stub("custom", "echo 1.2.3");
    stub("slow", "exec /bin/sleep 5");
    let tui = |id: &str, command: &str| catalog::Tui {
        id: id.into(),
        label: id.into(),
        command: command.into(),
        args: vec![],
    };
    let path = dir.path().as_os_str();
    let results =
        catalog::catalog_with_path([tui("codex", "my codex"), tui("extra", "custom")], path).await;
    assert_eq!(results.len(), 4);
    assert_eq!(results[0].version.as_deref(), Some("2.1.1 (Claude Code)"));
    assert_eq!(results[1].version.as_deref(), Some("codex-cli 0.157.1"));
    assert_eq!(results[2].version.as_deref(), Some("1.2.3"));
    assert!(!results[3].available);
    let start = Instant::now();
    let slow = catalog::probe(tui("slow", "slow"), path, Duration::from_millis(200)).await;
    assert!(slow.available && slow.version.is_none());
    assert!(start.elapsed() < Duration::from_secs(3));
}

fn replay(screen: &mut Observer, bytes: &[u8]) {
    for part in bytes.chunks(71) {
        screen.feed(part);
    }
}

#[test]
fn codex_osc9_requires_a_live_dialog_for_keys() {
    let mut tracker = Tracker::new(Rules::load("codex", None).unwrap());
    let mut screen = Observer::new(28, 100).unwrap();
    screen.feed(b"\x1b]0;done\x07\x1b]9;Hello!\x07");
    assert!(tracker.update(Instant::now(), &mut screen, None).is_none());
    screen.feed(include_bytes!("../agents/fixtures/codex-osc9.pty"));
    let state = tracker.update(Instant::now(), &mut screen, None).unwrap();
    assert_eq!((state.state, state.source), (WaitingApproval, Source::Osc));
    assert!(state.prompt_excerpt.unwrap().contains("echo hello"));
    assert!(tracker.decision_keys(&screen, true).is_none());
    screen.feed(include_bytes!("../agents/fixtures/codex-approval.pty"));
    let state = tracker.update(Instant::now(), &mut screen, None).unwrap();
    assert_eq!(state.source, Source::Osc);
    assert_eq!(tracker.decision_keys(&screen, true), Some(&b"y"[..]));
}

#[test]
fn codex_recordings() {
    let rules = Rules::load("codex", Some("codex-cli 0.157.1"))
        .unwrap()
        .unwrap();
    for (bytes, state) in [
        (
            &include_bytes!("../agents/fixtures/codex-approval.pty")[..],
            WaitingApproval,
        ),
        (
            &include_bytes!("../agents/fixtures/codex-idle.pty")[..],
            Idle,
        ),
    ] {
        let mut screen = Observer::new(28, 100).unwrap();
        let marker = bytes.windows(9).position(|w| w == b"interrupt").unwrap() + 9;
        replay(&mut screen, &bytes[..marker]);
        assert_eq!(
            rules.recognize(&screen),
            Some((Working, None)),
            "{:?}",
            screen.last_lines(20)
        );
        replay(&mut screen, &bytes[marker..]);
        let result = rules.recognize(&screen);
        assert_eq!(
            result.as_ref().map(|r| r.0),
            Some(state),
            "{:?}",
            screen.last_lines(20)
        );
        if state == WaitingApproval {
            assert!(result.unwrap().1.unwrap().contains("$ echo hello"));
        }
    }
}

#[derive(serde::Deserialize)]
struct Fixture {
    version: String,
    working: String,
    waiting_approval: String,
    idle: String,
}

#[test]
fn synthetic_claude_and_gemini() {
    for (agent, data) in [
        (
            "claude",
            include_str!("../agents/fixtures/claude-code.synthetic.toml"),
        ),
        (
            "gemini",
            include_str!("../agents/fixtures/gemini.synthetic.toml"),
        ),
    ] {
        let f: Fixture = toml::from_str(data).unwrap();
        let mut tracker = Tracker::new(Rules::load(agent, Some(&f.version)).unwrap());
        let mut screen = Observer::new(24, 100).unwrap();
        assert_eq!(tracker.current().state, Starting);
        for (input, state) in [
            (f.working, Working),
            (f.waiting_approval, WaitingApproval),
            (f.idle, Idle),
        ] {
            replay(&mut screen, input.as_bytes());
            assert!(tracker.decision_keys(&screen, true).is_none());
            let event = tracker.update(Instant::now(), &mut screen, None).unwrap();
            assert_eq!((event.state, event.source), (state, Source::Screen));
            if state == WaitingApproval {
                assert!(event.prompt_excerpt.unwrap().contains("echo hello"));
                assert_eq!(tracker.decision_keys(&screen, true), Some(&b"1"[..]));
                assert_eq!(tracker.decision_keys(&screen, false), Some(&b"\x1b"[..]));
                assert!(
                    tracker
                        .update(Instant::now() + Duration::from_secs(60), &mut screen, None)
                        .is_none()
                );
            }
        }
        assert_eq!(tracker.exited(true).unwrap().state, Done);
        assert!(tracker.exited(false).is_none());
    }
}

#[test]
fn no_guessing_from_history_questions_or_incomplete_dialogs() {
    assert!(Rules::load("unknown", None).unwrap().is_none());
    assert!(Rules::load("codex", Some("1.0.0")).unwrap().is_none());
    assert!(
        Rules::load("claude-code", Some("garbage"))
            .unwrap()
            .is_none()
    );
    let mut tracker = Tracker::new(Rules::load("codex", None).unwrap());
    let mut screen = Observer::new(28, 100).unwrap();
    screen.feed(b"Would you like to run the following command?\r\n1. Yes, proceed (y)\r\n\x07\x1b]0;[ ! ] Action Required | demo\x07");
    assert!(tracker.update(Instant::now(), &mut screen, None).is_none());
    assert!(tracker.decision_keys(&screen, true).is_none());
    screen.feed(include_bytes!("../agents/fixtures/codex-approval.pty"));
    assert_eq!(
        tracker
            .update(Instant::now(), &mut screen, None)
            .unwrap()
            .state,
        WaitingApproval
    );
    assert_eq!(tracker.decision_keys(&screen, true), Some(&b"y"[..]));
    screen.feed("\x1b[28;1H\x1b[K› Ask Codex to do anything".as_bytes());
    assert!(tracker.decision_keys(&screen, true).is_none());
    assert_eq!(
        tracker
            .update(Instant::now(), &mut screen, None)
            .unwrap()
            .state,
        Idle
    );
}

#[test]
fn observer_split_signals_redraw_and_alternate_screen() {
    let mut s = Observer::new(8, 40).unwrap();
    for &b in "a界\r\nb\x1b]0;before\x07\x1b]2;after\x1b\\\x1b]9;hey\x07\x1b]777;notify;title;msg\x1b\\\x1b]99;i=1:p=body;你好\x07\x07".as_bytes() { s.feed(&[b]); }
    assert_eq!(s.title(), "after");
    assert_eq!(s.last_lines(2), ["a界", "b"]);
    assert_eq!(s.cursor_position(), (1, 1));
    assert_eq!(
        s.drain_signals(),
        vec![
            Signal::Title("before".into()),
            Signal::Title("after".into()),
            Signal::Notification("hey".into()),
            Signal::Notification("msg".into()),
            Signal::Notification("你好".into()),
            Signal::Bell
        ]
    );
    let before = s.last_change_at();
    s.feed(b"\rb\x1b[?25l\x1b]9;4;1;50\x07");
    assert_eq!(s.last_change_at(), before);
    assert!(s.drain_signals().is_empty());
    s.feed(b"\x1b[?1049h\x1b[Halt");
    assert_eq!(s.last_lines(5), ["alt"]);
    s.feed(b"\x1b[?1049l");
    assert_eq!(s.last_lines(1), ["b"]);
    s.resize(12, 50).unwrap();
    assert_eq!(s.last_lines(2), ["a界", "b"]);
    s.feed(b"\x1b]9;");
    s.feed(&[b'x'; 4097]);
    s.feed(b"\x07\x1b]9;bad\x18");
    assert!(s.drain_signals().is_empty());
}

#[test]
fn priority_timeouts_and_terminal_states() {
    let mut t = Tracker::new(Rules::load("claude", None).unwrap());
    let mut s = Observer::new(10, 80).unwrap();
    s.feed("❯\x1b]9;working\x07".as_bytes());
    let event = t
        .update(
            Instant::now(),
            &mut s,
            Some(Notice {
                state: HookState::WaitingApproval,
                message: Some("Allow tool?".into()),
            }),
        )
        .unwrap();
    assert_eq!((event.state, event.source), (WaitingApproval, Source::Hook));
    assert!(t.decision_keys(&s, true).is_none());
    assert!(t.update(Instant::now(), &mut s, None).is_none());
    s.feed(b"\r\nclock: 1s");
    assert!(t.update(Instant::now(), &mut s, None).is_none());
    assert_eq!(t.current().source, Source::Hook);
    s.feed(b"\x1b]777;notify;Agent;working\x07");
    let e = t.update(Instant::now(), &mut s, None).unwrap();
    assert_eq!((e.state, e.source), (Working, Source::Osc));
    assert_eq!(t.exited(false).unwrap().state, Error);
    assert!(
        t.update(
            Instant::now(),
            &mut s,
            Some(Notice {
                state: HookState::Idle,
                message: None
            })
        )
        .is_none()
    );

    let mut t = Tracker::new(None);
    let start = Instant::now();
    assert!(
        t.update(start + Duration::from_secs(3), &mut s, None)
            .is_none()
    );
    assert_eq!(
        t.update(start + Duration::from_secs(4), &mut s, None)
            .unwrap()
            .state,
        Idle
    );
    assert_eq!(
        t.update(start + Duration::from_secs(30), &mut s, None)
            .unwrap()
            .state,
        Unknown
    );
    s.feed(b"\x1b]99;;waiting_approval\x07");
    assert_eq!(
        t.update(start + Duration::from_secs(31), &mut s, None)
            .unwrap()
            .state,
        WaitingApproval
    );
    assert!(
        t.update(start + Duration::from_secs(40), &mut s, None)
            .is_none()
    );
}
