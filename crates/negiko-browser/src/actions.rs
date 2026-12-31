use crate::{
    BrowserSession, BrowserStep as Step, WaitCondition,
    cdp::Cdp,
    gate,
    network::validate_url_with_ports,
    snapshot::{Node, Snapshot},
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use tokio::time::{Duration, Instant, sleep};

impl StepTarget for Step {
    fn target<'a>(&self, s: &'a Snapshot) -> Result<Option<&'a Node>> {
        Ok(match self {
            Step::Click { target_ref, .. }
            | Step::Hover { target_ref }
            | Step::Fill { target_ref, .. }
            | Step::Type { target_ref, .. }
            | Step::Select { target_ref, .. }
            | Step::Scroll {
                target_ref: Some(target_ref),
                ..
            } => Some(s.target(target_ref)?),
            Step::Press { .. } => s.nodes.iter().find(|n| n.focused),
            _ => None,
        })
    }
}
pub(crate) trait StepTarget {
    fn target<'a>(&self, s: &'a Snapshot) -> Result<Option<&'a Node>>;
}

impl Cdp {
    async fn node_fn(&self, world: i64, id: u64, function: &str, args: Value) -> Result<Value> {
        let node = self
            .call(
                "DOM.resolveNode",
                json!({
                    "backendNodeId":id,"executionContextId":world,"objectGroup":"negiko.action"
                }),
            )
            .await?;
        let result = self
            .call(
                "Runtime.callFunctionOn",
                json!({
                    "objectId":node["object"]["objectId"], "functionDeclaration":function,
                    "arguments":args, "returnByValue":true
                }),
            )
            .await;
        self.call(
            "Runtime.releaseObjectGroup",
            json!({"objectGroup":"negiko.action"}),
        )
        .await?;
        let mut result = result?;
        ensure!(
            result.get("exceptionDetails").is_none(),
            "invalid action for this element"
        );
        Ok(result["result"]["value"].take())
    }
    async fn center(&self, s: &Snapshot, node: &Node) -> Result<(f64, f64)> {
        self.call(
            "DOM.scrollIntoViewIfNeeded",
            json!({"backendNodeId":node.backend}),
        )
        .await?;
        let result = self
            .call("DOM.getContentQuads", json!({"backendNodeId":node.backend}))
            .await?;
        let q = result["quads"][0]
            .as_array()
            .filter(|q| q.len() == 8)
            .context("no visible quad")?;
        let (mut x, mut y) = (0., 0.);
        for p in q.as_chunks::<2>().0 {
            x += p[0].as_f64().context("quad x")? / 4.;
            y += p[1].as_f64().context("quad y")? / 4.;
        }
        // A landmark or heading must not be a way to click a nested button
        // (or an enclosing link) without checking that control's own label.
        let hit=self.node_fn(s.page.world,node.backend,r#"function(x,y){
            const el=this.getRootNode().elementFromPoint(x,y);
            const control=el?.closest('a[href],button,input,select,label,summary,[onclick],[role=button],[role=link],[role=menuitem]');
            return (this===el || this.contains(el)) && (!control || control===this)
                && !this.matches(':disabled,[aria-disabled=true]');
        }"#,json!([{"value":x},{"value":y}])).await?;
        ensure!(hit == true, "target disabled, covered or off screen");
        Ok((x, y))
    }
    pub(crate) async fn option_label(&self, world: i64, id: u64, value: &str) -> Result<String> {
        let name = self
            .node_fn(
                world,
                id,
                "function(value){return Array.from(this.options).find(o=>o.value===value)?.label}",
                json!([{"value":value}]),
            )
            .await?;
        Ok(name.as_str().context("no such select option")?.to_owned())
    }
    async fn wait(&self, condition: &WaitCondition) -> Result<()> {
        let start = Instant::now();
        let (delay, query) = match condition {
            WaitCondition::DelayMs(ms) => {
                ensure!(*ms <= 10000, "delay exceeds ten seconds");
                (*ms, String::new())
            }
            WaitCondition::Selector(v) => {
                (10000, format!("!!document.querySelector({})", json!(v)))
            }
            WaitCondition::Text(v) => (
                10000,
                format!("document.body.innerText.includes({})", json!(v)),
            ),
        };
        ensure!(query.len() <= 8192, "wait condition too long");
        let end = start + Duration::from_millis(delay);
        loop {
            let meta = self.inspect().await?;
            if !query.is_empty() && self.eval(meta.world, &query).await? == true {
                return Ok(());
            }
            if Instant::now() >= end {
                ensure!(query.is_empty(), "condition timed out");
                return Ok(());
            }
            sleep(Duration::from_millis(80).min(end.saturating_duration_since(Instant::now())))
                .await;
        }
    }
    async fn press(&self, key: &str) -> Result<()> {
        let (key, code, vk, text) = match key {
            "Enter" => ("Enter", "Enter", 13, "\r"),
            "Tab" => (key, key, 9, ""),
            "Escape" => (key, key, 27, ""),
            "Backspace" => (key, key, 8, ""),
            "Delete" => (key, key, 46, ""),
            "Space" | " " => (" ", "Space", 32, " "),
            "ArrowLeft" => (key, key, 37, ""),
            "ArrowUp" => (key, key, 38, ""),
            "ArrowRight" => (key, key, 39, ""),
            "ArrowDown" => (key, key, 40, ""),
            "Home" => (key, key, 36, ""),
            "End" => (key, key, 35, ""),
            _ if key.len() == 1 && key.as_bytes()[0].is_ascii_graphic() => (key, "", 0, key),
            _ => bail!("unsupported key"),
        };
        for ty in ["keyDown", "keyUp"] {
            self.call("Input.dispatchKeyEvent",json!({"type":ty,"key":key,"code":code,"windowsVirtualKeyCode":vk,"text":if ty=="keyDown"{text}else{""}})).await?;
        }
        Ok(())
    }
}
const SET: &str = r#"function(value,select){
 if(this.disabled || this.readOnly) throw Error();
 if(select){if(!(this instanceof HTMLSelectElement)|| !Array.from(this.options).some(o=>!o.disabled && o.value===value))throw Error();this.value=value;}
 else if(this instanceof HTMLTextAreaElement||this instanceof HTMLInputElement && !/^(file|button|submit|checkbox|radio|reset|image|hidden)$/.test(this.type))this.value=value;
 else if(this.isContentEditable)this.textContent=value;
 else throw Error();
 this.dispatchEvent(new Event('input',{bubbles:true}));this.dispatchEvent(new Event('change',{bubbles:true}));
}"#;
impl BrowserSession {
    pub(crate) async fn execute(&self, step: &Step, s: &Snapshot) -> Result<()> {
        let c = &self.cdp;
        let node = step.target(s)?;
        let id = node.map_or(0, |n| n.backend);
        match step {
            Step::Navigate { url } => {
                let url =
                    validate_url_with_ports(url, self.private, &self.config.allowed_local_ports)
                        .await?;
                if gate::challenge(url.as_str()) {
                    return Err(gate::blocked(url.as_str()).into());
                }
                let nav = c.call("Page.navigate", json!({"url":url.as_str()})).await?;
                ensure!(
                    nav.get("errorText").is_none(),
                    "navigation failed: {}",
                    nav["errorText"]
                );
                let until = Instant::now() + Duration::from_secs(10);
                loop {
                    match c.inspect().await {
                        Ok(meta)
                            if meta.ready
                                && (nav["loaderId"].is_null()
                                    || meta.document != s.page.document) =>
                        {
                            break;
                        }
                        Err(e) if e.is::<gate::Stop>() => return Err(e),
                        Err(e) if !e.to_string().contains("context") => return Err(e),
                        _ => (),
                    }
                    ensure!(Instant::now() < until, "navigation timeout");
                    sleep(Duration::from_millis(40)).await;
                }
            }
            Step::Click { .. } | Step::Hover { .. } => {
                let node = node.context("missing target")?;
                ensure!(!node.unsafe_link, "blocked link scheme");
                let (x, y) = c.center(s, node).await?;
                c.call(
                    "Input.dispatchMouseEvent",
                    json!({"type":"mouseMoved","x":x,"y":y}),
                )
                .await?;
                if let Step::Click { double, .. } = step {
                    for count in 1..=if *double { 2 } else { 1 } {
                        // Hover/scroll can replace the target or open a challenge.
                        let check = self.refs_check(s, node).await?;
                        let (x, y) = c.center(s, check.target(&node.id)?).await?;
                        for ty in ["mousePressed", "mouseReleased"] {
                            c.call(
                                "Input.dispatchMouseEvent",
                                json!({"type":ty,"x":x,"y":y,"button":"left","clickCount":count}),
                            )
                            .await?;
                        }
                    }
                }
            }
            Step::Fill { value, .. } | Step::Select { value, .. } => {
                c.node_fn(
                    s.page.world,
                    id,
                    SET,
                    json!([{"value":value},{"value":matches!(step,Step::Select{..})}]),
                )
                .await?;
            }
            Step::Type { text, .. } => {
                let editable=c.node_fn(s.page.world,id,
                    "function(){return this.isContentEditable || this instanceof HTMLTextAreaElement || this instanceof HTMLInputElement && !/^(file|button|submit|reset|image|checkbox|radio|hidden)$/.test(this.type)}",
                    json!([])).await?;
                ensure!(editable == true, "target is not editable");
                c.call("DOM.focus", json!({"backendNodeId":id})).await?;
                c.inspect().await?;
                c.call("Input.insertText", json!({"text":text})).await?;
            }
            Step::Press { key } => {
                ensure!(!node.is_some_and(|n| n.unsafe_link), "blocked link scheme");
                c.press(key).await?
            }
            Step::Wait { condition } => {
                let result = tokio::time::timeout(Duration::from_secs(10), c.wait(condition)).await;
                if result.is_err() && matches!(condition, WaitCondition::DelayMs(10000)) {
                    return Ok(());
                }
                return result.context("condition timed out")?;
            }
            Step::Scroll { delta_y, .. } => {
                if let Some(n) = node {
                    c.node_fn(
                        s.page.world,
                        n.backend,
                        "function(y){this.scrollBy(0,y)}",
                        json!([{"value":delta_y}]),
                    )
                    .await?;
                } else {
                    c.eval(s.page.world, &format!("scrollBy(0,{delta_y})"))
                        .await?;
                }
            }
        }
        sleep(Duration::from_millis(45)).await;
        Ok(())
    }
    async fn refs_check(&self, s: &Snapshot, node: &Node) -> Result<Snapshot> {
        let mut refs = self.refs.clone();
        let live = refs.read(&self.cdp).await?;
        let n = live.target(&node.id)?;
        ensure!(
            s.page.document == live.page.document
                && n.label == node.label
                && n.backend == node.backend
                && !n.unsafe_link,
            "target changed"
        );
        Ok(live)
    }
    pub(crate) async fn crop(
        &self,
        s: &Snapshot,
        target: Option<&str>,
        full: bool,
    ) -> Result<Vec<u8>> {
        let m = self.cdp.call("Page.getLayoutMetrics", json!({})).await?;
        let view = &m["cssVisualViewport"];
        let content = &m["cssContentSize"];
        let num = |v: &Value| v.as_f64().context("invalid screenshot geometry");
        let (mut x, mut y) = (num(&view["pageX"])?, num(&view["pageY"])?);
        let (w, h) = (num(&content["width"])?, num(&content["height"])?);
        let (width, height) = if let Some(id) = target {
            let n = s.target(id)?;
            let model = self
                .cdp
                .call("DOM.getBoxModel", json!({"backendNodeId":n.backend}))
                .await?;
            let q = model["model"]["border"]
                .as_array()
                .filter(|q| q.len() == 8)
                .context("no box")?;
            let (mut l, mut t, mut r, mut b) = (w, h, 0f64, 0f64);
            for p in q.as_chunks::<2>().0 {
                let a = x + num(&p[0])?;
                let d = y + num(&p[1])?;
                l = l.min(a);
                t = t.min(d);
                r = r.max(a);
                b = b.max(d);
            }
            x = (l - 12.).max(0.);
            y = (t - 12.).max(0.);
            ((r + 12.).min(w) - x, (b + 12.).min(h) - y)
        } else if full {
            x = 0.;
            y = 0.;
            (w, h)
        } else {
            (num(&view["clientWidth"])?, num(&view["clientHeight"])?)
        };
        ensure!(
            width > 0.
                && height > 0.
                && width <= 8192.
                && height <= 8192.
                && width * height <= 4_000_000.,
            "screenshot exceeds pixel limit"
        );
        let result=self.cdp.call("Page.captureScreenshot",json!({"format":"webp","quality":self.config.webp_quality,"fromSurface":true,"captureBeyondViewport":true,"clip":{"x":x,"y":y,"width":width,"height":height,"scale":1}})).await?;
        let b64 = result["data"].as_str().context("empty screenshot")?;
        ensure!(b64.len() <= 2_796_204, "screenshot too large");
        let bytes = STANDARD.decode(b64)?;
        ensure!(
            bytes.len() <= 2 << 20
                && bytes.starts_with(b"RIFF")
                && bytes.get(8..12) == Some(b"WEBP"),
            "invalid WebP"
        );
        Ok(bytes)
    }
}
