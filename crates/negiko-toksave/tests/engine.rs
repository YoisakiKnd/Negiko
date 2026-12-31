use negiko_protocol::{CanonicalMessage, ContentBlock, Role};
use negiko_toksave::*;
use serde_json::json;

fn measure(label: &str, raw: &str, out: &str) -> f64 {
    let a = estimate_tokens(raw);
    let b = estimate_tokens(out);
    let savings = 100. * (1. - b as f64 / a as f64);
    println!("{label}: {a} -> {b} tokens ({savings:.2}% saved)");
    savings
}

#[test]
fn cargo_failure_is_lossless() {
    let mut raw = (0..40)
        .map(|i| format!("   Compiling dependency_{i} v0.1.0\n"))
        .collect::<String>();
    for i in 0..250 {
        raw.push_str(&format!("test parser::unicode::case_{i} ... ok\n"))
    }
    let failure = "test parser::roundtrip ... FAILED\nfailures:\n---- parser::roundtrip stdout ----\nthread 'parser::roundtrip' panicked at src/parser.rs:118:27:\nassertion failed: left == right\n left: 5\nright: 9\nfailures: parser::roundtrip\ntest result: FAILED. 250 passed; 1 failed\nerror: test failed, to rerun pass --lib\n";
    raw.push_str(failure);
    assert_eq!(raw.lines().count(), 300);
    let out = compress_command_output(Some("cargo test"), &raw, 100);
    assert!(out.text.ends_with(failure));
    assert!(out.text.contains("250 passing tests & 40 compile steps"));
    assert!(measure("cargo", &raw, &out.text) >= 75.);
}
#[test]
fn terminal_frames_and_escapes() {
    let raw = "\x1b[2K⠋ Building... \r⠙ Building... \r".repeat(250) + "\x1b[32m✓ Built\x1b[0m";
    let out = scrubber::scrub(&raw);
    assert_eq!(out, "✓ Built");
    assert!(measure("spinner", &raw, &out) > 98.);
    assert_eq!(
        scrubber::scrub("\x1b]8;;url\x07link\x1b]8;;\x1b\\\r\n[12] wait\n[13] wait\n"),
        "link\n[12] wait\n[... repeated 1 times]\n"
    );
    assert_eq!(
        scrubber::scrub(&format!(
            "//# sourceMappingURL=data:text/plain;base64,{}!",
            "Qk0=".repeat(256)
        )),
        "//# sourceMappingURL=data:text/plain;base64,[omitted base64 payload: 1 KiB]!"
    );
}
#[test]
fn generated_diff_and_source_hunk() {
    let source = "diff --git a/lib.rs b/lib.rs\n--- a/lib.rs\n+++ b/lib.rs\n@@ -31,2 +31,2 @@\n fn check() {\n-  old();\n+  new();\n";
    let raw = format!(
        "diff --git a/Cargo.lock b/Cargo.lock\n--- a/Cargo.lock\n+++ b/Cargo.lock\n@@ -1 +1 @@\n-old-dep\n+new-dep\n{source}"
    );
    let out = compress_command_output(Some("git show"), &raw, 1000);
    assert_eq!(
        out.text,
        format!("[toksave: omitted Cargo.lock diff (+1/-1 lines)]\n{source}")
    );
    let tight = compress_command_output(None, &raw, 1);
    assert!(
        tight
            .text
            .contains("@@ -31,2 +31,2 @@\n-  old();\n+  new();")
    );
}
#[test]
fn rereads_and_ranges() {
    let mut tracker = SessionFileTracker::default();
    let raw = "    value = next_value() + 1;\n".repeat(200);
    let mut read = |range, s: &str, t, force| tracker.read("/src/lib.rs", range, s, t, force);
    assert_eq!(read("", &raw, 1, false), raw);
    assert_eq!(read("10..40", &raw, 2, false), raw);
    let pointer = read("", &raw, 3, false);
    assert!(pointer.contains("unchanged since turn #1"));
    assert!(measure("dedup", &raw, &pointer) > 90.);
    assert_eq!(read("", &raw, 4, true), raw);
    assert_eq!(read("", "changed", 5, false), "changed");
}
#[test]
fn symbol_lines() {
    for (file, sig) in [
        ("lib.rs", "pub async fn run() {"),
        ("view.tsx", "export function Component() {"),
    ] {
        let mut lines = vec!["    // implementation detail"; 400];
        lines[0] = "// header";
        lines[119] = sig;
        lines[218] = "}";
        let raw = lines.join("\n");
        let out = skeletonize_code(file, &raw, 260);
        assert!(out.starts_with("// header"));
        assert!(out.contains(&format!("L120-L219: {sig}")));
        assert!(out.contains("file has 400 lines"));
        assert!(measure(file, &raw, &out) > 75.);
    }
}
#[test]
fn deterministic_lazy_catalog() {
    let make = |name: &str| ToolSpec {
        name: name.into(),
        description: "a long schema description ".repeat(50),
        parameters: json!({"type":"object","properties":{"z":1,"a":[{"c":3,"b":2}]}}),
    };
    let tools = vec![
        make("web_search"),
        make("mcp__foo__scan"),
        make("read_file"),
        make("browser_click"),
    ];
    let mut other: Vec<_> = tools.iter().rev().cloned().collect();
    other[2].parameters = json!({"properties":{"a":[{"b":2,"c":3}],"z":1},"type":"object"});
    let mut a = LazyToolRegistry::new(tools);
    let mut b = LazyToolRegistry::new(other);
    assert_eq!(a.tools().len(), 2);
    assert!(a.saved_tokens() > 500);
    for g in ["browser", "mcp:foo", "web"] {
        let before = a.tools().to_owned();
        assert!(a.activate(g) && b.activate(g));
        assert!(!a.activate(g));
        assert!(a.tools().starts_with(&before));
        assert_eq!(
            serde_json::to_vec(a.tools()).unwrap(),
            serde_json::to_vec(b.tools()).unwrap()
        );
    }
}
fn history(n: usize) -> Vec<CanonicalMessage> {
    let mut messages = vec![];
    for i in 1..=n {
        for (role, block) in [
            (
                Role::Assistant,
                ContentBlock::ToolUse {
                    call_id: i.to_string(),
                    name: "read_file".into(),
                    input_json: r#"{"path":"file.txt"}"#.into(),
                },
            ),
            (
                Role::Tool,
                ContentBlock::ToolResult {
                    call_id: i.to_string(),
                    content: "source text\n".repeat(100),
                    is_error: false,
                },
            ),
        ] {
            messages.push(CanonicalMessage {
                id: Default::default(),
                role,
                blocks: vec![block],
                created_at_ms: 0,
                model_tag: None,
            });
        }
    }
    messages
}
#[test]
fn epochs_not_sliding_windows() {
    let c = EpochCompactor {
        keep_recent_turns: 6,
        high_watermark: 500,
    };
    let mut a = history(7);
    assert_eq!(c.compact(&mut a), 0);
    assert_eq!(a, history(7));
    let mut b = history(8);
    assert!(c.compact(&mut b) > 0);
    assert_eq!(b[4..], history(8)[4..]);
    let mut next = history(9);
    c.compact(&mut next);
    assert_eq!(next[..b.len()], b);
    assert_eq!(c.compact(&mut next), 0);
}
#[test]
fn projection_is_prefix_stable_and_session_scoped() {
    let mut a = history(2);
    let s = project_observations(&mut a);
    assert_eq!(s.dedup_hits, 1);
    let mut b = history(3);
    assert_eq!(project_observations(&mut b).dedup_hits, 2);
    assert_eq!(b[..a.len()], a);
}
#[test]
fn searches_and_fallback() {
    let input = (1..=50)
        .map(|n| format!("very/long/path.rs:{n}:match {n}\n"))
        .collect::<String>();
    let out = compress_command_output(Some("rg -n match"), &input, 1000);
    assert!(out.text.contains("path.rs (50 matches): L1: match 1"));
    assert!(out.text.contains("[+34 more matches in this file]"));
    let log = (0..100)
        .map(|i| {
            if i == 50 {
                "FATAL unexpected EOF\n".into()
            } else {
                format!("ordinary line {i}\n")
            }
        })
        .collect::<String>();
    let out = compress_command_output(None, &log, 100);
    assert!(out.text.starts_with("ordinary line 0\n") && out.text.ends_with("ordinary line 99\n"));
    assert!(
        out.text
            .contains("ordinary line 49\nFATAL unexpected EOF\nordinary line 51")
    );
    assert!(out.text.contains("lines,") && out.text.contains("tokens]"));
}
#[test]
fn concurrent_ledger() {
    let ledger = TokenSavingsLedger::default();
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| {
                for _ in 0..100 {
                    ledger.record_tool(100, 40, true)
                }
            });
        }
    });
    ledger.merge(TokenSavingsSnapshot {
        provider_cache_read_tokens: 40,
        provider_cache_write_tokens: 10,
        provider_uncached_input_tokens: 50,
        ..Default::default()
    });
    let s = ledger.snapshot();
    assert_eq!(s.cache_hit_ratio_bps(), 4000);
    assert_eq!(s.total_saved_tokens(), 24000);
    assert_eq!(s.dedup_hits, 400);
    assert_eq!(
        s,
        serde_json::from_value(serde_json::to_value(&s).unwrap()).unwrap()
    );
}
#[test]
fn projection_rebases_reads_after_an_epoch() {
    let mut messages = history(8);
    let raw = "nontrivial content\n".repeat(8000);
    for block in messages.iter_mut().flat_map(|m| &mut m.blocks) {
        if let ContentBlock::ToolResult { content, .. } = block {
            content.clone_from(&raw)
        }
    }
    let stats = project_observations(&mut messages);
    assert_eq!(stats.dedup_hits, 6);
    assert_eq!(
        stats.raw_tool_tokens,
        stats.saved_tool_tokens + stats.compressed_tool_tokens
    );
    let value = |i: usize| match &messages[i].blocks[0] {
        ContentBlock::ToolResult { content, .. } => content.as_str(),
        _ => panic!(),
    };
    assert!(value(1).starts_with("[archived tool output"));
    assert_eq!(value(3), raw);
    assert!(value(5).contains("unchanged since turn #2"));
}

#[test]
fn acknowledged_activation_only_and_stable_hashmaps() {
    use std::collections::HashMap;
    let mut params = HashMap::from([("z", json!(1)), ("a", json!({"b":true}))]);
    let first = canonicalize_json_keys(&json!(params));
    params.remove("z");
    params.insert("z", json!(1));
    assert_eq!(
        serde_json::to_vec(&first).unwrap(),
        serde_json::to_vec(&canonicalize_json_keys(&json!(params))).unwrap()
    );
    let tools: Vec<_> = [
        "web_search",
        "activate_tool_group",
        "read_file",
        "browser_click",
    ]
    .into_iter()
    .map(|name| ToolSpec {
        name: name.into(),
        description: String::new(),
        parameters: first.clone(),
    })
    .collect();
    let mut h = history(1);
    h[0].blocks[0] = ContentBlock::ToolUse {
        call_id: "1".into(),
        name: "activate_tool_group".into(),
        input_json: json!({"group":"browser"}).to_string(),
    };
    let (initial, _) = project_tools(tools.clone(), &h[..1]);
    let (active, _) = project_tools(tools, &h);
    assert_eq!(initial.len(), 2);
    assert!(active.starts_with(&initial));
    assert_eq!(active[2].name, "browser_click");
    let marker = vec![ToolSpec {
        name: "browser".into(),
        description: String::new(),
        parameters: json!({}),
    }];
    let (lazy, saved) = project_tools(marker.clone(), &h[..1]);
    assert_eq!(lazy.len(), 1);
    assert_eq!(lazy[0].name, "activate_tool_group");
    assert!(saved > 0);
    let (enabled, _) = project_tools(marker, &h);
    assert!(enabled.starts_with(&lazy));
    assert!(enabled.iter().any(|s| s.name == "browser_batch"));
    assert!(!enabled.iter().any(|s| s.name == "browser_decide"));
}

#[test]
fn computer_group_requires_activation_and_never_exports_decisions() {
    let marker = vec![ToolSpec {
        name: "computer".into(),
        description: String::new(),
        parameters: json!({}),
    }];
    let mut h = history(1);
    h[0].blocks[0] = ContentBlock::ToolUse {
        call_id: "1".into(),
        name: "activate_tool_group".into(),
        input_json: json!({"group":"computer"}).to_string(),
    };
    let (before, saved) = project_tools(marker.clone(), &h[..1]);
    assert_eq!(before.len(), 1);
    assert!(saved > 0);
    assert_eq!(before[0].name, "activate_tool_group");
    let (after, _) = project_tools(marker.clone(), &h);
    assert_eq!(after, project_tools(marker, &h).0);
    assert!(after.starts_with(&before) && after.iter().any(|s| s.name == "computer_batch"));
    assert!(!after.iter().any(|s| s.name == "computer_decide"));
    assert_eq!(project_tools(vec![], &h), (vec![], 0));
}
#[test]
fn diagnostic_spans_and_repeated_stack_frames() {
    let diagnostic = "warning: see src/main.rs:21:1\nerror[E0001]: bad input\n  --> src/main.rs:1:2\n  |\n1 | let bad = 3;\n  |     ^^^\n-expected\n+actual\nFAILED\n";
    for command in [
        "cargo check",
        "cargo clippy",
        "rustc",
        "vitest",
        "jest",
        "pytest",
        "go test",
        "nsh test",
    ] {
        let log = "   Checking lib v1.1.0\n".repeat(100) + diagnostic;
        let out = compress_command_output(Some(command), &log, 1);
        assert!(out.text.ends_with(diagnostic));
    }
    assert!(
        scrubber::scrub(&"  at app.run (main.js:22:13)\n".repeat(5)).contains("repeated 4 times")
    );
}

#[test]
fn estimator_benchmark() {
    let input = "test tokenizer::unicode_identifiers ... ok ✓\n".repeat(250);
    let start = std::time::Instant::now();
    let tokens = estimate_tokens(&input);
    for _ in 0..100 {
        assert_eq!(estimate_tokens(std::hint::black_box(&input)), tokens)
    }
    println!(
        "estimator: {} bytes, {:?}/iteration",
        input.len(),
        start.elapsed() / 101
    );
}

#[test]
fn exact_omitted_cost_and_utf8_single_line() {
    let middle = "one\ntwo\nthree\n";
    let out = compress_command_output(None, &format!("head\n{middle}tail\n"), 1);
    assert_eq!(
        out.text,
        format!(
            "head\n[toksave: omitted 3 lines, {} tokens]\ntail\n",
            estimate_tokens(middle)
        )
    );
    let raw = format!("begin {} end", "示例文字".repeat(500));
    let out = compress_command_output(None, &raw, 80);
    assert!(
        out.text.starts_with("begin") && out.text.ends_with("end") && out.saved_tokens() > 2500
    );
}

#[test]
fn estimator_calibration() {
    assert_eq!(estimate_tokens("abcdefgh"), 2);
    assert_eq!(estimate_tokens("{}()"), 2);
    assert_eq!(estimate_tokens("你好"), 3);
    assert_eq!(estimate_tokens(&"deadbeef".repeat(10)), 25);
    assert_eq!(
        estimate_json_tokens(&json!({"x":true})),
        estimate_tokens(r#"{"x":true}"#)
    );
}
