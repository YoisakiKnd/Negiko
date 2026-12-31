#![forbid(unsafe_code)]
//! Multi-user Negiko HTTP, WebSocket and LLM gateway.
mod auth;
mod bots;
mod bridge_hub;
mod cloud;
pub mod config;
mod crypto;
mod db;
mod error;
mod llm_gateway;
mod pairing;
pub mod providers;
mod relay;
mod studio;
mod threads;
mod web;

use anyhow::{Context, Result};
use axum::{Json, Router, extract::State, routing::get};
pub use config::HubConfig;
use std::{net::SocketAddr, sync::Arc};
use tokio::{
    net::TcpListener,
    sync::{Mutex, Semaphore},
    task::JoinHandle,
};
use tokio_util::{sync::CancellationToken, task::TaskTracker};
use tower_http::services::{ServeDir, ServeFile};

type App = Arc<Hub>;
struct Hub {
    cloud: Option<cloud::Storage>,
    db: sqlx::SqlitePool,
    vault: crypto::Vault,
    llm: negiko_llm::LlmClient,
    web: negiko_llm::WebClient,
    bridge_url: Option<String>,
    pairing: Mutex<pairing::Pairing>,
    relay: Mutex<relay::Relay>,
    turns: llm_gateway::Turns,
    password_slots: Arc<Semaphore>,
    stop: CancellationToken,
    tasks: TaskTracker,
}

/// Dropping the handle requests shutdown. Await shutdown() to drain sockets
/// and in-flight database writes before reopening or deleting the database.
pub struct ShutdownHandle {
    stop: CancellationToken,
    server: JoinHandle<std::io::Result<()>>,
}

impl ShutdownHandle {
    pub async fn shutdown(mut self) -> Result<()> {
        self.stop.cancel();
        (&mut self.server).await??;
        Ok(())
    }
}

impl Drop for ShutdownHandle {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

async fn health(State(app): State<App>) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "ok": true,
        "version": env!("CARGO_PKG_VERSION"),
        "cloud_workspace": app.cloud.is_some(),
    }))
}

pub async fn start_hub_server(config: HubConfig) -> Result<(SocketAddr, ShutdownHandle)> {
    let stop = CancellationToken::new();
    let app = Arc::new(Hub {
        cloud: cloud::Storage::new(&config)?,
        vault: crypto::Vault::new(config.dev_master_key)?,
        bridge_url: config.bridge_url()?,
        db: db::connect(&config.database_url).await?,
        llm: negiko_llm::LlmClient::new()?,
        web: negiko_llm::WebClient::new(),
        pairing: Mutex::default(),
        relay: Mutex::default(),
        turns: Default::default(),
        password_slots: Arc::new(Semaphore::new(4)),
        stop: stop.clone(),
        tasks: TaskTracker::new(),
    });
    for seed in config.shared_providers {
        let mut input = seed.provider;
        anyhow::ensure!(input.id.is_some(), "shared provider id required");
        if let Some(name) = seed.api_key_env {
            input.api_key = Some(
                std::env::var(&name)
                    .with_context(|| format!("missing provider environment variable {name}"))?,
            );
        }
        providers::store(&app, None, input)
            .await
            .context("cannot seed shared provider")?;
    }
    let api = auth::routes()
        .route("/health", get(health))
        .merge(providers::routes())
        .merge(threads::routes())
        .merge(studio::routes())
        .merge(web::routes())
        .merge(bots::routes())
        .merge(pairing::routes())
        .merge(bridge_hub::routes())
        .fallback(|| async { axum::http::StatusCode::NOT_FOUND });
    let mut router = Router::new().nest("/api/v1", api).with_state(app.clone());
    if let Some(dir) = config.static_dir {
        let index = ServeFile::new(dir.join("index.html"));
        router = router.fallback_service(ServeDir::new(dir).fallback(index));
    }
    let listener = TcpListener::bind(config.bind_addr).await?;
    let addr = listener.local_addr()?;
    let server = tokio::spawn(async move {
        let result = axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(app.stop.clone().cancelled_owned())
        .await;
        app.stop.cancel();
        app.tasks.close();
        app.tasks.wait().await;
        app.db.close().await;
        result
    });
    Ok((addr, ShutdownHandle { stop, server }))
}
