use negiko_hub::{HubConfig, start_hub_server};
use serde_json::{Value, json};

#[tokio::test]
async fn library_still_requires_a_master_key() {
    if std::env::var_os("NEGIKO_MASTER_KEY").is_none() {
        let result = start_hub_server(HubConfig {
            bind_addr: ([127, 0, 0, 1], 0).into(),
            database_url: "sqlite::memory:".into(),
            ..Default::default()
        })
        .await;
        assert!(
            result
                .err()
                .unwrap()
                .to_string()
                .contains("NEGIKO_MASTER_KEY")
        );
    }
}

#[tokio::test]
async fn public_health_and_spa_share_one_origin() -> anyhow::Result<()> {
    let web = tempfile::tempdir()?;
    let html = "<main>Negiko Web Hub</main>";
    std::fs::write(web.path().join("index.html"), html)?;
    for enabled in [true, false] {
        let (addr, server) = start_hub_server(HubConfig {
            bind_addr: ([127, 0, 0, 1], 0).into(),
            database_url: "sqlite::memory:".into(),
            static_dir: Some(web.path().into()),
            enable_cloud_workspace: enabled,
            dev_master_key: Some([7; 32]),
            ..Default::default()
        })
        .await?;
        let get = |path: &str| reqwest::get(format!("http://{addr}{path}"));
        let health = get("/api/v1/health").await?.error_for_status()?;
        assert_eq!(
            health.json::<Value>().await?,
            json!({
                "ok": true, "version": env!("CARGO_PKG_VERSION"), "cloud_workspace": enabled
            })
        );
        for path in ["/", "/studio/workspace"] {
            assert_eq!(get(path).await?.error_for_status()?.text().await?, html);
        }
        assert_eq!(get("/api/v1/missing").await?.status(), 404);
        server.shutdown().await?;
    }
    Ok(())
}
