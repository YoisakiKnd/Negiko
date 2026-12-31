use crate::{ComputerGate, ComputerStep, DesktopAppInfo, collapse::Snapshot};
use anyhow::{Result, ensure};
use std::time::{Duration, Instant};
use uuid::Uuid;
#[derive(Debug)]
pub(crate) struct Block(pub ComputerGate);
impl std::fmt::Display for Block {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}", self.0)
    }
}
impl std::error::Error for Block {}
pub(crate) fn deny(reason: &str) -> anyhow::Error {
    Block(ComputerGate::TargetDenied {
        reason: reason.into(),
    })
    .into()
}
pub(crate) fn allowed_name(name: &str) -> Result<()> {
    let flat: String = name
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect();
    let forbidden = [
        "negiko",
        "nshappnegiko",
        "securityagent",
        "keychainaccess",
        "systempreferences",
        "systemsettings",
        "preferencesecurity",
        "coreservicesuiagent",
        "usernotificationcenter",
        "notificationcenter",
        "terminal",
        "iterm",
        "ghostty",
        "sshaskpass",
        "securityuiagent",
        "authorizationhost",
        "loginwindow",
        "passwords",
        "tccd",
        "pinentry",
        "1password",
        "bitwarden",
    ];
    if forbidden.iter().any(|s| flat.contains(s))
        || ["终端", "系统设置", "钥匙串访问"]
            .iter()
            .any(|s| name.contains(s))
    {
        return Err(deny("protected application or security surface"));
    }
    Ok(())
}
pub(crate) fn pid(pid: u32) -> Result<()> {
    if pid <= 1 || pid > i32::MAX as u32 || pid == std::process::id() {
        return Err(deny("self or reserved PID"));
    }
    Ok(())
}
pub(crate) fn app(info: &DesktopAppInfo) -> Result<()> {
    pid(info.pid)?;
    ensure!(
        !info.bundle_id.is_empty() && !info.name.is_empty(),
        "unidentified application"
    );
    allowed_name(&info.bundle_id)?;
    allowed_name(&info.name)
}
pub(crate) fn window_title(title: &str) -> Result<()> {
    let title = title.to_lowercase();
    if [
        "negiko",
        "pasteguard",
        "keychain access",
        "ssh-askpass",
        "securityagent",
        "钥匙串访问",
    ]
    .iter()
    .any(|s| title.contains(s))
    {
        return Err(deny("protected window"));
    }
    Ok(())
}
pub(crate) fn risky(label: &str) -> bool {
    let s = label.to_lowercase();
    s.split(|c: char| !c.is_ascii_alphabetic()).any(|word| {
        matches!(
            word,
            "send"
                | "delete"
                | "remove"
                | "trash"
                | "pay"
                | "purchase"
                | "buy"
                | "format"
                | "erase"
                | "quit"
                | "publish"
                | "transfer"
                | "checkout"
                | "discard"
                | "uninstall"
                | "submit"
                | "allow"
                | "authorize"
                | "approve"
                | "post"
                | "share"
                | "withdraw"
                | "payment"
                | "destroy"
        )
    }) || [
        "发送",
        "删除",
        "移到废纸篓",
        "清倒废纸篓",
        "付款",
        "购买",
        "抹掉",
        "退出",
        "支付",
        "转账",
        "发布",
        "格式化",
        "移除",
        "允许",
        "汇款",
        "分享",
        "提交",
        "注销",
    ]
    .iter()
    .any(|w| s.contains(w))
}
#[derive(PartialEq)]
pub(crate) struct Risk {
    pub session: Uuid,
    pub step: ComputerStep,
    pub gate: ComputerGate,
    pub state: String,
    geometry: Vec<crate::Rect>,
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
/// Opaque, non-Clone, non-serializable capability consumed on the next attempt.
pub struct OperatorDecision(Pending);
impl OperatorDecision {
    pub(crate) fn from_pending(p: Pending) -> Self {
        Self(p)
    }
    pub(crate) fn allows(self, risk: &Risk) -> bool {
        self.0.at.elapsed() < Duration::from_secs(60) && self.0.risk == *risk
    }
}
pub(crate) fn risk(
    session: Uuid,
    step: &ComputerStep,
    s: &Snapshot,
    target: Option<usize>,
) -> Result<Option<Risk>> {
    use ComputerStep::*;
    let (id, label, operation) = match step {
        Click {
            double, secondary, ..
        } => {
            let n = &s.controls[target.expect("resolved click")];
            if !risky(&n.action_label) {
                return Ok(None);
            }
            (
                n.id.clone(),
                n.action_label.clone(),
                format!("click (double={double}, secondary={secondary})"),
            )
        }
        PressKey { key_chord } => {
            let key = crate::actions::parse_key(key_chord)?;
            let focused = s.controls.iter().find(|c| c.focused);
            let default = s.controls.iter().find(|c| c.default_button);
            let dangerous = key.command && matches!(key.code, 12 | 51 | 117 | 36 | 76 | 13 | 1)
                || matches!(key.code, 51 | 117);
            let activation = matches!(key.code, 36 | 49 | 76);
            let candidate = [focused, default]
                .into_iter()
                .flatten()
                .find(|n| risky(&n.action_label));
            if !dangerous && !(activation && candidate.is_some()) {
                return Ok(None);
            }
            (
                candidate.map_or("window", |n| n.id.as_str()).into(),
                candidate
                    .map_or(key_chord.as_str(), |n| n.action_label.as_str())
                    .into(),
                key_chord.clone(),
            )
        }
        _ => return Ok(None),
    };
    let reason = format!(
        "{operation} in {} (PID {}, window {}). Confirm once locally.",
        s.app, s.pid, s.window
    );
    Ok(Some(Risk {
        session,
        step: step.clone(),
        gate: ComputerGate::ApprovalRequired {
            target_ref: id,
            label,
            reason,
        },
        state: s.full(),
        geometry: std::iter::once(s.bounds)
            .chain(s.controls.iter().map(|c| c.bounds))
            .collect(),
    }))
}
