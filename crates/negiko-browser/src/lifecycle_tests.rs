use super::*;
#[tokio::test]
#[cfg(unix)]
async fn drop_reaps_managed_chrome() -> Result<()> {
    if discover().is_none() {
        return Ok(());
    }
    let session = BrowserSession::open(BrowserOptions::default()).await?;
    let pid = rustix::process::Pid::from_raw(session.pid().unwrap() as i32).unwrap();
    drop(session);
    timeout(Duration::from_secs(3), async {
        while rustix::process::test_kill_process(pid).is_ok() {
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await?;
    Ok(())
}
use tokio::{
    net::TcpListener,
    time::{Duration, timeout},
};

#[tokio::test]
async fn attached_context_blocks_browser_initiated_loopback_and_does_not_own_chrome() -> Result<()>
{
    if discover().is_none() {
        return Ok(());
    }
    let (ws, mut owner) = launcher::launch(&BrowserOptions::default()).await?;
    let endpoint = Some(format!(
        "http://127.0.0.1:{}",
        reqwest::Url::parse(&ws)?.port().unwrap()
    ));
    let attached = BrowserSession::open(BrowserOptions {
        endpoint,
        ..Default::default()
    })
    .await?;
    assert!(attached.pid().is_none());
    let local = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", local.local_addr()?);
    // Deliberately skip the client's URL preflight: a redirect, form submit
    // or script resource request is generated inside Chromium, not by act().
    let navigate = attached.cdp.call("Page.navigate", json!({"url":url}));
    let reply = tokio::select! {
        result=timeout(Duration::from_secs(6),navigate)=>result??,
        _=local.accept()=>panic!("Chrome bypassed mandatory proxy"),
    };
    assert!(reply["errorText"].is_string(), "{reply}");
    attached.close().await?;
    let client = Cdp::connect(&ws).await?;
    client.root("Browser.getVersion", json!({})).await?;
    let _ = client.root("Browser.close", json!({})).await;
    owner.as_mut().unwrap().reap().await?;
    Ok(())
}
