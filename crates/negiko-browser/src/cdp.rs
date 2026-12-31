//! One reader per browser socket. IDs span browser and flattened target sessions.
use anyhow::{Context, Result, ensure};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
    time::timeout,
};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};

pub(crate) type Reply = oneshot::Sender<Value>;
pub(crate) struct Cdp {
    tx: mpsc::Sender<(Value, Reply)>,
    reader: Option<JoinHandle<()>>,
    challenge: Arc<OnceLock<String>>,
    owned: Arc<OnceLock<(String, String)>>,
    session: Option<String>,
}
impl Drop for Cdp {
    fn drop(&mut self) {
        if let Some(reader) = &self.reader {
            reader.abort();
        } else if let Some(session) = self.session.take() {
            let _ = self.tx.try_send((
                json!({"sessionId":session,"method":"Negiko.close","params":{}}),
                oneshot::channel().0,
            ));
        }
    }
}
impl Cdp {
    pub async fn connect(endpoint: &str) -> Result<Self> {
        let cfg = WebSocketConfig::default()
            .max_message_size(Some(16 << 20))
            .max_frame_size(Some(16 << 20));
        let (mut socket, _) = timeout(
            Duration::from_secs(6),
            connect_async_with_config(endpoint, Some(cfg), false),
        )
        .await??;
        let (tx, mut rx) = mpsc::channel::<(Value, Reply)>(32);
        let challenge = Arc::new(OnceLock::new());
        let owned = Arc::new(OnceLock::<(String, String)>::new());
        let scope = owned.clone();
        let latch = challenge.clone();
        let reader = tokio::spawn(async move {
            let mut pending = HashMap::<u64, Reply>::new();
            let mut id = 0u64;
            loop {
                let outgoing = tokio::select! {
                    item = rx.recv() => {
                        let Some((mut req, reply)) = item else { break };
                        pending.retain(|_, tx| !tx.is_closed());
                        if pending.len() >= 32 || reply.is_closed() { continue }
                        id += 1;
                        req["id"] = id.into();
                        pending.insert(id, reply);
                        req
                    }
                    frame = socket.next() => {
                        let Some(Ok(frame)) = frame else { break };
                        if frame.is_close() { break }
                        let Message::Text(s) = frame else { continue };
                        let Ok(mut msg) = serde_json::from_str::<Value>(&s) else { break };
                        if let Some(id) = msg["id"].as_u64() {
                            if let Some(reply) = pending.remove(&id) { let _ = reply.send(msg); }
                            continue
                        }
                        let params = msg["params"].take();
                        match msg["method"].as_str().unwrap_or_default() {
                            "Page.frameNavigated" | "Page.frameRequestedNavigation" | "Page.javascriptDialogOpening" => {
                                let url = params["frame"]["url"].as_str().or_else(||params["url"].as_str()).unwrap_or_default();
                                if crate::gate::challenge(url) || params["message"].as_str().is_some_and(crate::gate::challenge) {
                                    let _ = latch.set(url.chars().take(1024).collect());
                                }
                                continue
                            }
                            "Target.targetCreated" => {
                                // Never close an existing user's tab on an attached browser.
                                let Some((ctx, main)) = scope.get() else { continue };
                                let t = &params["targetInfo"];
                                if t["type"] != "page" || t["browserContextId"] != *ctx || t["targetId"] == *main { continue }
                                id += 1;
                                json!({"id":id,"method":"Target.closeTarget","params":{"targetId":t["targetId"]}})
                            }
                            _ => continue,
                        }
                    }
                };
                if socket
                    .send(Message::Text(outgoing.to_string().into()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        });
        Ok(Self {
            tx,
            reader: Some(reader),
            challenge,
            owned,
            session: None,
        })
    }
    pub fn relayed(
        tx: mpsc::Sender<(Value, Reply)>,
        session: String,
        challenge: Arc<OnceLock<String>>,
    ) -> Self {
        Self {
            tx,
            session: Some(session),
            challenge,
            reader: None,
            owned: Default::default(),
        }
    }
    pub async fn close_relay(&mut self) -> Result<()> {
        self.request("Negiko.close", json!({}), self.session.as_deref())
            .await?;
        self.session = None;
        Ok(())
    }
    pub fn challenge(&self) -> Option<String> {
        self.challenge.get().cloned()
    }
    pub fn attach(&mut self, id: String, context: &str, target: &str) {
        let _ = self.owned.set((context.into(), target.into()));
        self.session = Some(id)
    }
    async fn request(&self, method: &str, params: Value, session: Option<&str>) -> Result<Value> {
        let (tx, rx) = oneshot::channel();
        let mut req = json!({"method":method,"params":params});
        if let Some(s) = session {
            req["sessionId"] = s.into()
        }
        self.tx
            .try_send((req, tx))
            .map_err(|_| anyhow::anyhow!("CDP busy or disconnected"))?;
        let mut msg = timeout(Duration::from_secs(12), rx)
            .await
            .with_context(|| format!("CDP timeout: {method}"))??;
        ensure!(
            msg.get("error").is_none(),
            "{method}: {}",
            msg["error"]["message"]
        );
        msg.get_mut("result")
            .map(Value::take)
            .context("malformed CDP reply")
    }
    pub async fn root(&self, method: &str, params: Value) -> Result<Value> {
        self.request(method, params, None).await
    }
    pub async fn call(&self, method: &str, params: Value) -> Result<Value> {
        if let Some(reason) = self.challenge() {
            return Err(crate::gate::blocked(&reason).into());
        }
        self.request(
            method,
            params,
            Some(self.session.as_deref().context("no target")?),
        )
        .await
    }
    pub async fn eval(&self, world: i64, expression: &str) -> Result<Value> {
        let mut response = self
            .call(
                "Runtime.evaluate",
                json!({"expression":expression,"contextId":world,"returnByValue":true}),
            )
            .await?;
        ensure!(
            response.get("exceptionDetails").is_none(),
            "page evaluation failed"
        );
        Ok(response["result"]["value"].take())
    }
}
