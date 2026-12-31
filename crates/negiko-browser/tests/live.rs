use axum::{Router, response::Html, routing::get};
use negiko_browser::{
    BrowserGate::*, BrowserOptions, BrowserSession, BrowserStep::*, WaitCondition, discover,
};
use negiko_toksave::estimate_tokens;
const HTML: &str = include_str!("fixtures/page.html");
fn id(text: &str, label: &str) -> String {
    text.lines()
        .find(|s| s.contains(label) && s.contains("@b"))
        .unwrap_or_else(|| panic!("missing {label}: {text}"))
        .split_whitespace()
        .find(|s| s.starts_with("@b"))
        .unwrap()
        .into()
}
fn click(text: &str, label: &str) -> negiko_browser::BrowserStep {
    Click {
        target_ref: id(text, label),
        double: false,
    }
}
#[tokio::test]
async fn chrome_modal_batch_roi_and_gates() -> anyhow::Result<()> {
    if discover().is_none() {
        eprintln!("SKIP: no installed Chromium");
        return Ok(());
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/", listener.local_addr()?);
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            Router::new().route("/", get(|| async { Html(HTML) })),
        )
        .await
        .unwrap()
    });
    let mut b = BrowserSession::open(BrowserOptions {
        allow_private_network: true,
        ..Default::default()
    })
    .await?;
    let pid = b.pid().unwrap();
    let initial = b.act(Navigate { url: url.clone() }, false, None).await?;
    println!(
        "html={} ax={} full={}\n{}",
        estimate_tokens(HTML),
        initial.raw_tokens,
        initial.emitted_tokens,
        initial.text
    );
    assert!(
        initial.error.is_none() && !initial.delta && initial.webp_base64.is_none(),
        "{initial:?}"
    );
    assert!(
        initial.text.contains("Search")
            && !["Invisible", "Hidden", "Off tree"]
                .iter()
                .any(|s| initial.text.contains(s))
    );
    let canvas = id(&initial.text, "Preview");
    assert!(!initial.text.contains("never-echo"));
    let edit = b
        .batch(
            &[
                Hover {
                    target_ref: id(&initial.text, "Open Modal"),
                },
                Type {
                    target_ref: id(&initial.text, "Search"),
                    text: "term".into(),
                },
                Press { key: "Tab".into() },
                Select {
                    target_ref: id(&initial.text, "Sort"),
                    value: "desc".into(),
                },
                click(&initial.text, "Visible only"),
                Scroll {
                    target_ref: None,
                    delta_y: 16,
                },
                Wait {
                    condition: WaitCondition::Text("Catalog".into()),
                },
            ],
            false,
            None,
        )
        .await?;
    assert_eq!(edit.completed_steps, 7, "{edit:?}");
    assert!(
        edit.text.contains("term")
            && edit.text.contains("Descending")
            && edit.text.contains("checked"),
        "{edit:?}"
    );
    let change = b
        .act(click(&initial.text, "Open Modal"), false, None)
        .await?;
    println!("modal delta={}\n{}", change.emitted_tokens, change.text);
    assert!(
        change.delta && change.text.contains("[dialog") && change.emitted_tokens < 120,
        "{change:?}"
    );
    let result = b
        .batch(
            &[
                Fill {
                    target_ref: id(&change.text, "Project"),
                    value: "studio".into(),
                },
                click(&change.text, "Save"),
                Wait {
                    condition: WaitCondition::Selector("[aria-label='Saved studio']".into()),
                },
            ],
            false,
            None,
        )
        .await?;
    assert!(
        result.text.contains("Saved studio")
            && result.completed_steps == 3
            && result.webp_base64.is_none(),
        "{result:?}"
    );
    let bytes = b.capture_screenshot(Some(&canvas), false).await?;
    assert!(bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP");
    println!("WebP ROI {} bytes", bytes.len());
    let buy = click(&initial.text, "Confirm Purchase");
    let gate = b.act(buy.clone(), false, None).await?;
    assert!(matches!(gate.gate, Some(ApprovalRequired { .. })) && gate.completed_steps == 0);
    let permit = b.decide(true)?;
    let done = b.act(buy, false, permit).await?;
    assert!(done.text.contains("Approved"), "{done:?}");
    let denied = b.act(click(&initial.text, "删除账号"), false, None).await?;
    assert!(matches!(denied.gate, Some(ApprovalRequired { .. })));
    let refreshed = b.act(Navigate { url }, false, None).await?;
    assert!(!refreshed.delta && refreshed.text.contains("[Page]"));
    let stale = b
        .batch(
            &[
                click(&initial.text, "Challenge"),
                click(&refreshed.text, "Challenge"),
            ],
            false,
            None,
        )
        .await?;
    assert!(stale.error.is_some() && stale.completed_steps == 0 && stale.gate.is_none());
    let blocked = b
        .batch(
            &[
                click(&refreshed.text, "Challenge"),
                click(&refreshed.text, "Open Modal"),
            ],
            false,
            None,
        )
        .await?;
    assert!(
        matches!(blocked.gate, Some(HumanVerificationRequired { .. }))
            && blocked.completed_steps == 1,
        "{blocked:?}"
    );
    assert!(b.capture_screenshot(None, false).await.is_err());
    b.close().await?;
    #[cfg(unix)]
    assert!(
        rustix::process::test_kill_process(rustix::process::Pid::from_raw(pid as i32).unwrap())
            .is_err()
    );
    server.abort();
    Ok(())
}
