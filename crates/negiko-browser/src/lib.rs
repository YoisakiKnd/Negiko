#![forbid(unsafe_code)]
//! Isolated Chromium context, one observable baseline and one-shot operator decisions.
mod actions;
mod cdp;
mod diff;
mod extension;
mod gate;
mod launcher;
#[cfg(test)]
mod lifecycle_tests;
mod network;
mod relay;
mod snapshot;
use actions::StepTarget;
use anyhow::{Context, Result, ensure};
use cdp::Cdp;
pub use gate::OperatorDecision;
use gate::{Pending, Risk, Stop};
pub use launcher::{BrowserOptions, discover};
pub use negiko_protocol::{
    BrowserDriverMode, BrowserEngineConfig, BrowserGate, BrowserOutput, BrowserStep, WaitCondition,
};
pub use network::{validate_url, validate_url_with_ports};
pub use relay::BrowserRelay;
use serde_json::json;
use snapshot::{Refs, Snapshot};

pub struct BrowserSession {
    cdp: Cdp,
    managed: Option<launcher::Managed>,
    context: String,
    _proxy: Option<network::Proxy>,
    private: bool,
    config: BrowserEngineConfig,
    refs: Refs,
    baseline: Option<Snapshot>,
    stop: Option<BrowserGate>,
    pending: Option<Pending>,
}
impl BrowserSession {
    pub async fn open(opts: BrowserOptions) -> Result<Self> {
        Self::open_configured(opts, BrowserEngineConfig::default(), None).await
    }
    pub async fn open_configured(
        mut opts: BrowserOptions,
        config: BrowserEngineConfig,
        relay: Option<&BrowserRelay>,
    ) -> Result<Self> {
        if config.driver == BrowserDriverMode::ExtensionRelay {
            ensure!(
                !opts.allow_private_network,
                "relay requires explicit local ports"
            );
            let cdp = relay
                .context("relay not started")?
                .open(&config.allowed_local_ports)
                .await?;
            return Self::initialize(cdp, None, String::new(), None, false, config).await;
        }
        if let Some(path) = &config.chrome_path {
            opts.executable = Some(path.into());
        }
        opts.headless &= config.headless;
        let (endpoint, managed) = launcher::launch(&opts).await?;
        let mut cdp = Cdp::connect(&endpoint).await?;
        let mut params = json!({"disposeOnDetach":true});
        let proxy = if opts.allow_private_network {
            None
        } else {
            let proxy = network::Proxy::start(config.allowed_local_ports.clone()).await?;
            params["proxyServer"] = json!(proxy.url);
            params["proxyBypassList"] = json!("<-loopback>");
            Some(proxy)
        };
        let res = cdp.root("Target.createBrowserContext", params).await?;
        let context = res["browserContextId"]
            .as_str()
            .context("no context")?
            .to_owned();
        cdp.root(
            "Browser.setDownloadBehavior",
            json!({"behavior":"deny","browserContextId":context}),
        )
        .await?;
        let target = cdp
            .root(
                "Target.createTarget",
                json!({"url":"about:blank","browserContextId":context}),
            )
            .await?;
        let session = cdp
            .root(
                "Target.attachToTarget",
                json!({"targetId":target["targetId"],"flatten":true}),
            )
            .await?;
        cdp.attach(
            session["sessionId"]
                .as_str()
                .context("no page session")?
                .into(),
            &context,
            target["targetId"].as_str().context("no page target")?,
        );
        cdp.root(
            "Target.setDiscoverTargets",
            json!({"discover":true,"filter":[{"type":"page"}]}),
        )
        .await?;
        Self::initialize(
            cdp,
            managed,
            context,
            proxy,
            opts.allow_private_network,
            config,
        )
        .await
    }
    async fn initialize(
        cdp: Cdp,
        managed: Option<launcher::Managed>,
        context: String,
        proxy: Option<network::Proxy>,
        private: bool,
        config: BrowserEngineConfig,
    ) -> Result<Self> {
        cdp.call("Page.enable", json!({})).await?;
        cdp.call("Accessibility.enable", json!({})).await?;
        cdp.call(
            "Emulation.setDeviceMetricsOverride",
            json!({"width":config.viewport_w,"height":config.viewport_h,"deviceScaleFactor":1,"mobile":false}),
        )
        .await?;
        Ok(Self {
            cdp,
            managed,
            context,
            _proxy: proxy,
            private,
            config,
            refs: Refs::default(),
            baseline: None,
            stop: None,
            pending: None,
        })
    }
    pub fn pid(&self) -> Option<u32> {
        self.managed.as_ref()?.pid()
    }
    pub async fn close(mut self) -> Result<()> {
        if self.config.driver == BrowserDriverMode::ExtensionRelay {
            return self.cdp.close_relay().await;
        }
        let result = self
            .cdp
            .root(
                "Target.disposeBrowserContext",
                json!({"browserContextId":self.context}),
            )
            .await;
        if let Some(m) = self.managed.as_mut() {
            let _ = self.cdp.root("Browser.close", json!({})).await;
            m.reap().await?;
        }
        result.map(|_| ())
    }
    /// Only call after a trusted operator allowed the last ApprovalRequired.
    /// No serialized tool parameter can mint this capability.
    pub fn decide(&mut self, allow: bool) -> Result<Option<OperatorDecision>> {
        let pending = self.pending.take().context("no pending browser approval")?;
        Ok(allow.then(|| OperatorDecision::approved(pending)))
    }
    pub fn gate(&self) -> Option<&BrowserGate> {
        self.stop.as_ref()
    }
    async fn risk(&self, step: &BrowserStep, s: &Snapshot) -> Result<Option<Risk>> {
        let n = step.target(s)?;
        let mut label = n.map_or(String::new(), |n| n.label.clone());
        if let BrowserStep::Press { key } = step {
            if !matches!(key.as_str(), "Enter" | " " | "Space" | "Delete") {
                return Ok(None);
            }
            label.push(' ');
            label.push_str(&s.page.implicit);
            if key == "Delete" {
                label.push_str(" Delete");
            }
        } else if !matches!(step, BrowserStep::Click { .. } | BrowserStep::Select { .. }) {
            return Ok(None);
        }
        if let BrowserStep::Select { value, .. } = step {
            label.push(' ');
            label.push_str(value);
            let option = self
                .cdp
                .option_label(s.page.world, n.context("missing select")?.backend, value)
                .await?;
            label.push(' ');
            label.push_str(&option);
        }
        if !self.config.require_high_risk_approval || !gate::risky(&label) {
            return Ok(None);
        }
        let action = match step {
            BrowserStep::Click { double: true, .. } => "double click",
            BrowserStep::Click { .. } => "click",
            BrowserStep::Press { key } => key,
            _ => "select",
        };
        let origin = reqwest::Url::parse(&s.page.url)?
            .origin()
            .ascii_serialization();
        let gate = BrowserGate::ApprovalRequired {
            target_ref: n.map_or("focused", |n| n.id.as_str()).into(),
            label: label.chars().take(512).collect(),
            reason: format!(
                "Irreversible or external action: {action} on {origin}. Ask the operator."
            ),
        };
        Ok(Some(Risk {
            step: step.clone(),
            doc: s.page.document.clone(),
            url: s.page.url.clone(),
            backend: n.map_or(0, |n| n.backend),
            gate,
        }))
    }
    pub async fn snapshot(&mut self, full: bool) -> Result<BrowserOutput> {
        self.batch(&[], full, None).await
    }
    pub async fn act(
        &mut self,
        step: BrowserStep,
        full: bool,
        decision: Option<OperatorDecision>,
    ) -> Result<BrowserOutput> {
        self.batch(&[step], full, decision).await
    }
    pub async fn batch(
        &mut self,
        steps: &[BrowserStep],
        full: bool,
        decision: Option<OperatorDecision>,
    ) -> Result<BrowserOutput> {
        ensure!(
            steps.len() <= 32 && serde_json::to_vec(steps)?.len() <= 128 * 1024,
            "batch exceeds limits"
        );
        if let Some(gate) = &self.stop {
            return Ok(BrowserOutput {
                gate: Some(gate.clone()),
                ..Default::default()
            });
        }
        self.pending = None;
        let mut completed = 0;
        let result = self.run(steps, full, decision, &mut completed).await;
        match result {
            Err(e) if e.is::<Stop>() => {
                let gate = e.downcast::<Stop>()?.0;
                self.stop = Some(gate.clone());
                Ok(BrowserOutput {
                    gate: Some(gate),
                    completed_steps: completed,
                    ..Default::default()
                })
            }
            other => other,
        }
    }
    async fn run(
        &mut self,
        steps: &[BrowserStep],
        full: bool,
        mut decision: Option<OperatorDecision>,
        completed: &mut usize,
    ) -> Result<BrowserOutput> {
        let mut current = self.refs.read(&self.cdp).await?;
        let mut out = BrowserOutput::default();
        for step in steps {
            let grant = decision.take();
            match self.risk(step, &current).await {
                Ok(Some(risk)) if !grant.is_some_and(|d| d.allows(&risk)) => {
                    out.gate = Some(risk.gate.clone());
                    self.pending = Some(Pending::new(risk));
                    break;
                }
                Err(e) if e.is::<Stop>() => return Err(e),
                Err(e) => {
                    out.error = Some(e.to_string());
                    break;
                }
                _ => {}
            }
            match self.execute(step, &current).await {
                Err(e) if e.is::<Stop>() => return Err(e),
                Err(e) => out.error = Some(e.to_string()),
                Ok(()) => *completed += 1,
            }
            current = self.refs.read(&self.cdp).await?;
            if out.error.is_some() {
                break;
            }
        }
        let mut report = diff::render(if full { None } else { self.baseline.as_ref() }, &current);
        report.completed_steps = *completed;
        report.gate = out.gate;
        report.error = out.error;
        self.baseline = Some(current);
        Ok(report)
    }
    pub async fn capture_screenshot(
        &mut self,
        target_ref: Option<&str>,
        full_page: bool,
    ) -> Result<Vec<u8>> {
        ensure!(self.stop.is_none(), "human verification required");
        let result = async {
            let s = self.refs.read(&self.cdp).await?;
            self.crop(&s, target_ref, full_page).await
        }
        .await;
        if let Err(e) = &result
            && let Some(stop) = e.downcast_ref::<Stop>()
        {
            self.stop = Some(stop.0.clone());
        }
        result
    }
}
