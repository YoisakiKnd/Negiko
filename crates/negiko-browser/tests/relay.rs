use anyhow::Result;
use futures_util::{SinkExt, StreamExt};
use negiko_browser::{
    BrowserDriverMode, BrowserEngineConfig, BrowserGate, BrowserOptions, BrowserRelay,
    BrowserSession, BrowserStep,
};
use serde_json::{Value, json};
use std::{fs, time::Duration};
use tokio::time::timeout;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Error, Message, client::IntoClientRequest},
};

const TOKEN: &str = "0123456789abcdef0123456789abcdef";
const OTHER: &str = "0123456789abcdef0123456789abcdee";
fn endpoint(port: u16, token: &str) -> String {
    format!(
        "ws://127.0.0.1:{port}/ws/browser-relay?token={token}&instance=885fb193-791b-4fb7-83ed-4abec575393f"
    )
}
fn message(data: Value) -> Message {
    Message::Text(data.to_string().into())
}
#[tokio::test]
async fn exports_private_self_contained_bundle() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let relay = BrowserRelay::bind(dir.path().into(), 0, TOKEN.into()).await?;
    relay.export()?;
    let manifest: Value = serde_json::from_slice(&fs::read(dir.path().join("manifest.json"))?)?;
    assert_eq!(manifest["manifest_version"], 3);
    assert_eq!(manifest["name"], "Negiko Browser");
    assert_eq!(
        manifest["permissions"],
        json!(["debugger", "tabs", "tabGroups", "storage", "alarms"])
    );
    assert_eq!(
        manifest["host_permissions"],
        json!(["<all_urls>", "http://127.0.0.1/*", "http://localhost/*"])
    );
    for (size, file) in manifest["icons"].as_object().unwrap() {
        let png = fs::read(dir.path().join(file.as_str().unwrap()))?;
        assert_eq!(&png[..8], &[137, 80, 78, 71, 13, 10, 26, 10]);
        for chunk in png[16..24].as_chunks::<4>().0 {
            assert_eq!(u32::from_be_bytes(*chunk), size.parse::<u32>()?);
        }
    }
    for file in ["background.js", "popup.html", "popup.js"] {
        assert!(!fs::read_to_string(dir.path().join(file))?.contains(TOKEN));
    }
    let path = dir.path().join("config.json");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&path)?.permissions().mode() & 0o777, 0o600);
    }
    let cfg: Value = serde_json::from_slice(&fs::read(path)?)?;
    assert_eq!(cfg, json!({"port":relay.status().relay_port,"token":TOKEN}));
    assert!(!serde_json::to_string(&relay.status())?.contains(TOKEN));
    Ok(())
}
#[tokio::test]
async fn rejects_web_origin_bad_token_and_stale_worker() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let relay = BrowserRelay::bind(dir.path().into(), 0, TOKEN.into()).await?;
    let port = relay.status().relay_port;
    let url = endpoint(port, TOKEN);
    for (token, origin) in [
        (TOKEN, "http://evil.example"),
        (TOKEN, "https://evil.example"),
        (TOKEN, "null"),
        (OTHER, "chrome-extension://abcd"),
    ] {
        let mut req = endpoint(port, token).into_client_request()?;
        req.headers_mut().insert("origin", origin.parse()?);
        assert!(matches!(connect_async(req).await,Err(Error::Http(resp)) if resp.status()==403));
    }
    let (mut ws, _) = connect_async(&url).await?;
    ws.send(message(json!({"method":"Negiko.hello","params":{"browser_name":"Brave","extension_version":"1.0.0"}}))).await?;
    timeout(Duration::from_secs(2), async {
        while relay.status().browser_name.is_none() {
            tokio::task::yield_now().await
        }
    })
    .await?;
    assert_eq!(relay.status().browser_name.as_deref(), Some("Brave"));
    relay.rotate(OTHER.into())?;
    assert!(!relay.status().connected);
    assert!(!matches!(
        timeout(Duration::from_secs(2), ws.next()).await?,
        Some(Ok(Message::Text(_)))
    ));
    assert!(connect_async(url).await.is_err());
    let _fresh = connect_async(endpoint(port, OTHER)).await?;
    let cfg: Value = serde_json::from_slice(&fs::read(dir.path().join("config.json"))?)?;
    assert_eq!(cfg["token"], OTHER);
    Ok(())
}

#[tokio::test]
async fn extension_cdp_roundtrip_network_checks_and_gates() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let relay = BrowserRelay::bind(dir.path().into(), 0, TOKEN.into()).await?;
    let mut req = endpoint(relay.status().relay_port, TOKEN).into_client_request()?;
    req.headers_mut().insert(
        "origin",
        "chrome-extension://abcdefghijklmnopabcdefghijklmnop".parse()?,
    );
    let (mut ws, _) = connect_async(req).await?;
    let worker = tokio::spawn(async move {
        let mut validated = 0;
        let mut ax = 0;
        while let Some(Ok(Message::Text(line))) = ws.next().await {
            let req: Value = serde_json::from_str(&line).unwrap();
            let session = &req["sessionId"];
            assert!(session.is_string());
            let method = req["method"].as_str().unwrap();
            let result = match method {
                "Negiko.open" => {
                    for (id, url) in [
                        ("local", "http://localhost:5173/"),
                        ("blocked", "http://127.0.0.1:3000/"),
                    ] {
                        ws.send(message(json!({"sessionId":session,"method":"Fetch.requestPaused","params":{"requestId":id,"url":url}}))).await.unwrap();
                    }
                    json!({})
                }
                "Fetch.continueRequest" | "Fetch.failRequest" => {
                    assert_eq!(
                        method == "Fetch.continueRequest",
                        req["params"]["requestId"] == "local"
                    );
                    validated += 1;
                    json!({})
                }
                "Page.enable" | "Accessibility.enable" | "Negiko.close" => json!({}),
                "Emulation.setDeviceMetricsOverride" => {
                    assert_eq!(req["params"]["width"], 900);
                    json!({})
                }
                "Page.getFrameTree" => {
                    json!({"frameTree":{"frame":{"loaderId":"stable","id":"f","url":"http://localhost:5173/"}}})
                }
                "Page.createIsolatedWorld" => json!({"executionContextId":2}),
                "Runtime.evaluate" => {
                    json!({"result":{"value":{"blocked":false,"ready":true,"title":"Test","url":"http://localhost:5173/"}}})
                }
                "Accessibility.getFullAXTree" => {
                    ax += 1;
                    json!({"nodes":[{"nodeId":"1","backendDOMNodeId":1,"role":{"value":"button"},"name":{"value":"Confirm Purchase"},"properties":[],"childIds":[]}]})
                }
                "DOMSnapshot.captureSnapshot" => {
                    json!({"strings":["BUTTON","visible","block"],"documents":[{"nodes":{"nodeName":[0],"parentIndex":[-1],"backendNodeId":[1],"attributes":[[]]},"layout":{"nodeIndex":[0],"styles":[[1,2]],"bounds":[[0,0,50,20]]}}]})
                }
                _ => panic!("unexpected method {method}"),
            };
            if ax == 2 && method == "Page.getFrameTree" {
                ws.send(message(json!({"sessionId":session,"method":"Page.frameNavigated","params":{"frame":{"url":"https://example.org/captcha"}}}))).await.unwrap();
                ax += 1;
            }
            ws.send(message(json!({"id":req["id"],"result":result})))
                .await
                .unwrap();
            if method == "Negiko.close" {
                assert_eq!(validated, 2);
                return;
            }
        }
        panic!("worker disconnected");
    });
    timeout(Duration::from_secs(2), async {
        while !relay.status().connected {
            tokio::task::yield_now().await
        }
    })
    .await?;
    let config = BrowserEngineConfig {
        driver: BrowserDriverMode::ExtensionRelay,
        viewport_w: 900,
        allowed_local_ports: vec![5173],
        ..Default::default()
    };
    let mut b =
        BrowserSession::open_configured(BrowserOptions::default(), config, Some(&relay)).await?;
    assert_eq!(relay.status().attached_tabs, 1);
    let snapshot = b.snapshot(true).await?;
    assert!(snapshot.text.contains("Confirm Purchase"));
    let out = b
        .act(
            BrowserStep::Click {
                target_ref: "@b1".into(),
                double: false,
            },
            false,
            None,
        )
        .await?;
    assert!(
        matches!(out.gate, Some(BrowserGate::ApprovalRequired { .. })),
        "{out:?}"
    );
    let stop = b.snapshot(true).await?;
    assert!(matches!(
        stop.gate,
        Some(BrowserGate::HumanVerificationRequired { .. })
    ));
    assert!(b.capture_screenshot(None, false).await.is_err());
    b.close().await?;
    worker.await?;
    assert_eq!(relay.status().attached_tabs, 0);
    Ok(())
}
