use crate::{BrowserGate, BrowserStep, cdp::Cdp};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

pub(crate) fn challenge(s: &str) -> bool {
    let lower = s.to_lowercase();
    [
        "captcha",
        "challenges.cloudflare.com",
        "cf-turnstile",
        "altcha",
        "verify you are human",
        "confirm you are human",
        "verify you're human",
        "verify that you are human",
        "security check",
        "human verification",
        "checking your browser",
    ]
    .iter()
    .any(|p| lower.contains(p))
}
pub(crate) fn risky(label: &str) -> bool {
    let lower = label.to_lowercase();
    lower.split(|c: char| !c.is_ascii_alphabetic()).any(|w| {
        matches!(
            w,
            "pay"
                | "payment"
                | "purchase"
                | "checkout"
                | "buy"
                | "delete"
                | "remove"
                | "transfer"
                | "publish"
                | "send"
                | "subscribe"
                | "donate"
                | "withdraw"
        )
    }) || [
        "支付",
        "付款",
        "购买",
        "删除",
        "转账",
        "发布",
        "发送",
        "注销",
        "下单",
        "结账",
        "check out",
    ]
    .iter()
    .any(|w| lower.contains(w))
}

/// Kept entirely in-process. A decision is bound to one exact operation and
/// document, not a model-provided flag, reusable ref or blanket session grant.
#[derive(PartialEq, Clone)]
pub(crate) struct Risk {
    pub step: BrowserStep,
    pub doc: String,
    pub backend: u64,
    pub gate: BrowserGate,
    pub url: String,
}
pub(crate) struct Pending {
    risk: Risk,
    at: Instant,
}
impl Pending {
    pub fn new(risk: Risk) -> Self {
        Self {
            risk,
            at: Instant::now(),
        }
    }
}
pub struct OperatorDecision(Pending);
impl OperatorDecision {
    pub(crate) fn approved(p: Pending) -> Self {
        Self(p)
    }
    pub(crate) fn allows(&self, risk: &Risk) -> bool {
        self.0.at.elapsed() < Duration::from_secs(60) && &self.0.risk == risk
    }
}

pub(crate) struct Page {
    pub world: i64,
    pub document: String,
    pub url: String,
    pub title: String,
    pub y: i64,
    pub max_y: i64,
    pub ready: bool,
    pub implicit: String,
}
fn frame_challenge(tree: &Value) -> bool {
    challenge(tree["frame"]["url"].as_str().unwrap_or_default())
        || tree["childFrames"]
            .as_array()
            .is_some_and(|children| children.iter().any(frame_challenge))
}
// Isolated world: a site cannot monkey-patch the DOM APIs used for the gate.
const INSPECT: &str = r#"(()=>{
 const info=[document.title, location.href, document.body?.innerText || ''];
 const scan=root=>{
   for(const el of root.querySelectorAll('iframe,frame,script[src],[class],[id],altcha-widget,[data-sitekey]')) {
     const sig=[el.localName,el.getAttribute('src'),el.title,el.id,el.getAttribute('class'),el.getAttribute('aria-label')].join(' ');
     if(/captcha|challenges\.cloudflare\.com|cf-turnstile|altcha|security check|verify you are human|confirm you are human/i.test(sig))return true;
   }
   for(const el of root.querySelectorAll('*'))if(el.shadowRoot && scan(el.shadowRoot))return true;
   return false;
 };
 const active=document.activeElement;
 const submit=active?.form?.querySelector('button:not([type]),[type=submit],input[type=image]');
 const label=e=>e?[e.innerText,e.getAttribute('aria-label'),e.title,e.type==='submit'?e.value:''].join(' ').trim():'';
 return {title:document.title,url:location.href,ready:document.readyState!=='loading', y:Math.round(scrollY),max:Math.max(0,document.documentElement.scrollHeight-innerHeight),
   implicit:[label(active===document.body?null:active),label(submit)].join(' ').trim().slice(0,1024),
   blocked:scan(document)||/captcha|cf-turnstile|altcha|verify (that )?you( are|'re) human|confirm you are human|security check|human verification|checking your browser/i.test(info.join(' ').replace(/\s+/g,' '))};
})()"#;
impl Cdp {
    pub async fn inspect(&self) -> Result<Page> {
        let tree = self.call("Page.getFrameTree", json!({})).await?;
        let root = &tree["frameTree"];
        let frame = &root["frame"];
        let url = frame["url"]
            .as_str()
            .context("missing page URL")?
            .to_owned();
        if frame_challenge(root) || self.challenge().is_some() {
            return Err(blocked(&url).into());
        }
        let ctx = self
            .call(
                "Page.createIsolatedWorld",
                json!({"frameId":frame["id"],"worldName":"negiko.inspection"}),
            )
            .await?;
        let world = ctx["executionContextId"]
            .as_i64()
            .context("missing isolated world")?;
        let meta = self.eval(world, INSPECT).await?;
        if meta["blocked"] != false || self.challenge().is_some() {
            return Err(blocked(&url).into());
        }
        let current = meta["url"].as_str().context("missing document URL")?;
        ensure!(
            current == "about:blank"
                || current.starts_with("http://")
                || current.starts_with("https://"),
            "blocked document scheme"
        );
        Ok(Page {
            world,
            document: frame["loaderId"].as_str().context("missing loader")?.into(),
            url: current.into(),
            title: meta["title"].as_str().unwrap_or_default().into(),
            ready: meta["ready"] == true,
            y: meta["y"].as_i64().unwrap_or(0),
            max_y: meta["max"].as_i64().unwrap_or(0),
            implicit: meta["implicit"].as_str().unwrap_or_default().into(),
        })
    }
}
#[derive(Debug)]
pub(crate) struct Stop(pub BrowserGate);
impl std::fmt::Display for Stop {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}", self.0)
    }
}
impl std::error::Error for Stop {}
pub(crate) fn blocked(url: &str) -> Stop {
    Stop(BrowserGate::HumanVerificationRequired {
        reason: "Human verification detected. Stop and ask the human user.".into(),
        url: url.into(),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gates() {
        for label in [
            "Confirm Purchase",
            "删除账号",
            "PAY now",
            "发布",
            "Remove account",
        ] {
            assert!(risky(label));
        }
        assert!(!risky("display"));
        for s in [
            "reCAPTCHA",
            "hcaptcha",
            "ALTCHA",
            "cf-turnstile",
            "Verify you are human",
            " confirm you are human",
            "Security Check",
        ] {
            assert!(challenge(s))
        }
    }
}
