//! Wire-level CDP fixture. Deliberately return the two parallel snapshot
//! replies in reverse order, with normal asynchronous events interleaved.
use futures_util::{SinkExt, StreamExt};
use negiko_browser::{BrowserGate, BrowserOptions, BrowserSession, BrowserStep, WaitCondition};
use negiko_toksave::estimate_tokens;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio_tungstenite::{accept_async, tungstenite::Message};

fn fixture(modal: bool) -> (String, Value, Value) {
    let mut html = String::new();
    let mut nodes = Vec::new();
    let roles = [
        "button",
        "link",
        "textbox",
        "searchbox",
        "combobox",
        "checkbox",
        "radio",
        "switch",
        "tab",
        "menuitem",
        "slider",
        "heading",
    ];
    let count = if modal { 502 } else { 500 };
    for i in 0..count {
        let (role, name) = match i {
            0..36 => (roles[i % roles.len()], format!("Control {i:02}")),
            36..39 => ("button", "Hidden".into()),
            500 => ("dialog", "Editor".into()),
            501 => ("button", "Save".into()),
            _ => ("generic", String::new()),
        };
        let hide = match i {
            36 => "aria-hidden=true",
            37 => "style='visibility:hidden'",
            38 => "style='height:0'",
            _ => "",
        };
        html.push_str(&format!("<div class='card panel flex row bg-white' data-row='{i}' role='{role}' aria-label='{name}' {hide}></div>"));
        nodes.push(json!({"nodeId":i.to_string(),"backendDOMNodeId":i+1,"ignored":false,"role":{"type":"role","value":role},"name":{"type":"computedString","value":name},"properties":[],"childIds":[]}));
    }
    let dom = json!({"strings":["DIV","visible","block","hidden","aria-hidden","true"],"documents":[{"nodes":{
        "nodeName":vec![0;count],"parentIndex":vec![-1;count],"backendNodeId":(1..=count).collect::<Vec<_>>(),
        "attributes":(0..count).map(|i|if i==36{vec![4,5]}else{vec![]}).collect::<Vec<_>>()},
        "layout":{"nodeIndex":(0..count).collect::<Vec<_>>(),
        "styles":(0..count).map(|i|if i==37{[3,2]}else{[1,2]}).collect::<Vec<_>>(),
        "bounds":(0..count).map(|i|[0,i*30,100,if i==38{0}else{30}]).collect::<Vec<_>>()}}]});
    (html, json!({"nodes":nodes}), dom)
}
#[tokio::test]
async fn noisy_500_node_delta_and_hard_stop() -> anyhow::Result<()> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let endpoint = Some(format!(
        "ws://{}/devtools/browser/mock",
        listener.local_addr()?
    ));
    let task = tokio::spawn(async move {
        let mut ws = accept_async(listener.accept().await.unwrap().0)
            .await
            .unwrap();
        let mut phase = 0;
        let mut delayed = None;
        while let Some(Ok(Message::Text(line))) = ws.next().await {
            let req: Value = serde_json::from_str(&line).unwrap();
            let method = req["method"].as_str().unwrap();
            if !method.starts_with("Target.") && !method.starts_with("Browser.") {
                assert_eq!(req["sessionId"], "s1")
            }
            let result = match method {
                "Target.createBrowserContext" => json!({"browserContextId":"ctx"}),
                "Target.createTarget" => json!({"targetId":"page"}),
                "Target.attachToTarget" => json!({"sessionId":"s1"}),
                "Page.getFrameTree" => {
                    let mut frame = json!({"frame":{"loaderId":"stable","id":"f","url":"https://example.com/"}});
                    if phase >= 3 {
                        frame["childFrames"] = json!([{"frame":{"url":"https://challenges.cloudflare.com/turnstile/"}}]);
                    }
                    json!({"frameTree":frame})
                }
                "Page.createIsolatedWorld" => json!({"executionContextId":3}),
                "Runtime.evaluate" => {
                    json!({"result":{"value":{"blocked":false,"ready":true,"title":"Fixture","url":"https://example.com/"}}})
                }
                "Accessibility.getFullAXTree" => fixture(phase > 0).1,
                "DOMSnapshot.captureSnapshot" => fixture(phase > 0).2,
                "Target.disposeBrowserContext" => {
                    assert_eq!(phase, 3);
                    ws.send(Message::Text(
                        json!({"id":req["id"],"result":{}}).to_string().into(),
                    ))
                    .await
                    .unwrap();
                    return;
                }
                "Browser.setDownloadBehavior"
                | "Page.enable"
                | "Accessibility.enable"
                | "Target.setDiscoverTargets"
                | "Emulation.setDeviceMetricsOverride" => json!({}),
                _ => panic!("unexpected (possibly unsafe) CDP method: {method}"),
            };
            let reply = Message::Text(json!({"id":req["id"],"result":result}).to_string().into());
            if matches!(
                method,
                "DOMSnapshot.captureSnapshot" | "Accessibility.getFullAXTree"
            ) {
                if delayed.is_none() {
                    delayed = Some(reply);
                    continue;
                }
                phase += 1;
                ws.send(Message::Text(
                    json!({"method":"Page.loadEventFired","params":{}})
                        .to_string()
                        .into(),
                ))
                .await
                .unwrap();
            }
            ws.send(reply).await.unwrap();
            if let Some(late) = delayed.take() {
                ws.send(late).await.unwrap()
            }
        }
        panic!("context leaked")
    });
    let mut b = BrowserSession::open(BrowserOptions {
        endpoint,
        ..Default::default()
    })
    .await?;
    let first = b.snapshot(false).await?;
    let delta = b.snapshot(false).await?;
    let second = b.snapshot(true).await?;
    let html = estimate_tokens(&fixture(false).0);
    println!(
        "500-node fixture: raw HTML={html} raw AX={} Ref-DSL={} post-modal full={} delta={}\n{}",
        first.raw_tokens,
        first.emitted_tokens,
        second.emitted_tokens,
        delta.emitted_tokens,
        delta.text
    );
    assert!(!first.delta && !second.delta && delta.delta);
    assert!(first.emitted_tokens * 100 <= 15 * first.raw_tokens.min(html));
    assert_eq!(first.text.matches("@b").count(), 36);
    for i in 0..36 {
        assert!(first.text.contains(&format!("Control {i:02}")))
    }
    assert!(!first.text.contains("Hidden"));
    assert!(second.text.starts_with(&first.text));
    assert!(delta.text.contains("+ @b37 [dialog") && !delta.text.contains("Control"));
    assert!(delta.emitted_tokens < 120 && delta.emitted_tokens * 4 <= second.emitted_tokens);
    let click = BrowserStep::Click {
        target_ref: "@b1".into(),
        double: false,
    };
    let denied = b
        .batch(
            &[
                click.clone(),
                BrowserStep::Wait {
                    condition: WaitCondition::DelayMs(10000),
                },
            ],
            false,
            None,
        )
        .await?;
    assert_eq!(denied.completed_steps, 0);
    assert!(matches!(
        denied.gate,
        Some(BrowserGate::HumanVerificationRequired { .. })
    ));
    assert_eq!(b.act(click, false, None).await?.gate, denied.gate);
    assert!(b.decide(true).is_err());
    b.close().await?;
    task.await?;
    Ok(())
}
