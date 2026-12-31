//! One serial native lane per node. Only compact snapshots survive a call.
//! Decisions are delivered to local operators, never via the model catalog.
use crate::{NodeHandle, Origin};
use anyhow::{Context, Result, bail, ensure};
use negiko_computer::{ComputerGate, ComputerReport, ComputerSession, OperatorDecision};
use negiko_computer::{
    ComputerStep,
    policy::{ActionLog, AppPolicy, now_ms},
};
use negiko_protocol::ComputerActionLogEntry;
use negiko_protocol::{
    ControlOp as Op, PermissionKind, PermissionOption, SecurityMode, UnifiedEvent,
};
use negiko_toksave::TokenSavingsLedger;
use serde_json::Value;
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Clone, Copy)]
struct Owner {
    origin: Origin,
    thread: Option<Uuid>,
    epoch: u64,
}
impl PartialEq for Owner {
    fn eq(&self, other: &Self) -> bool {
        self.origin == other.origin
            && self.thread == other.thread
            && (self.origin == Origin::Local || self.epoch == other.epoch)
    }
}
struct Slot {
    id: Uuid,
    owner: Owner,
    pid: u32,
    window: u32,
    last: Instant,
    session: ComputerSession,
    pending: Option<crate::mobile_pairing::Gate>,
    pending_app: Option<(String, String)>,
    grant: Option<OperatorDecision>,
}
#[derive(Default)]
struct Desktop {
    slots: Vec<Slot>,
    policy: AppPolicy,
    path: Option<std::path::PathBuf>,
    log: ActionLog,
}
impl Desktop {
    fn settings(&mut self, op: Op) -> Result<Op> {
        let mut next = self.policy.clone();
        match op {
            Op::ComputerConfigSet { config } => next.config = config,
            Op::ComputerApprovalGrant {
                bundle_id,
                app_name,
            } => next.grant(bundle_id, app_name)?,
            Op::ComputerApprovalRevoke { bundle_id } => next.revoke(&bundle_id),
            Op::ComputerConfigGet => return Ok(self.state()),
            Op::ComputerActionLogQuery => {
                return Ok(Op::ComputerActionLog {
                    entries: self.log.entries(),
                });
            }
            _ => bail!("invalid computer settings operation"),
        }
        crate::engine_save(self.path.as_deref(), &next)?;
        self.policy = next;
        // Invalidate outstanding grants and prompts on policy changes.
        for slot in &mut self.slots {
            slot.pending = None;
            slot.grant = None;
            slot.pending_app = None;
        }
        Ok(self.state())
    }
    fn state(&self) -> Op {
        Op::ComputerConfigState {
            config: self.policy.config.clone(),
            approvals: self.policy.approvals.clone(),
        }
    }
}
#[derive(Default)]
pub struct ComputerSessionManager {
    desktop: Arc<Mutex<Desktop>>,
}
#[derive(Default)]
struct Reply {
    captured: Option<Op>,
    session: Option<Uuid>,
    report: ComputerReport,
    event: Option<(Uuid, UnifiedEvent)>,
}
fn tool_op(name: &str, mut args: Value) -> Result<Op> {
    let spec = negiko_protocol::computer_tools()
        .into_iter()
        .find(|s| s.name == name)
        .context("unknown computer tool")?;
    if args.is_null() {
        args = serde_json::json!({});
    }
    let fields = args
        .as_object_mut()
        .context("expected computer tool arguments")?;
    ensure!(
        fields
            .keys()
            .all(|k| spec.parameters["properties"].get(k).is_some()),
        "unknown computer tool field"
    );
    fields.insert("op".into(), name.replacen('_', ".", 1).into());
    Ok(serde_json::from_value(args)?)
}
impl Slot {
    fn operate(
        &mut self,
        op: Op,
        authorized: impl Fn() -> bool,
        policy: &mut AppPolicy,
        path: Option<&std::path::Path>,
        log: &mut ActionLog,
    ) -> Result<Reply> {
        self.pending = None;
        self.pending_app = None;
        let permit = self.grant.take();
        let (app, window) = self.session.target()?;
        let summary = match &op {
            Op::ComputerAct { step, .. } => match step {
                ComputerStep::Click { .. } => "click",
                ComputerStep::Fill { .. } => "fill",
                ComputerStep::SetValue { .. } => "set_value",
                ComputerStep::Scroll { .. } => "scroll",
                ComputerStep::PressKey { .. } => "press_key",
                ComputerStep::Wait { .. } => "wait",
            },
            Op::ComputerBatch { .. } => "batch",
            Op::ComputerScreenshot { .. } => "screenshot",
            Op::ComputerCaptureWindowQuick { .. } => "capture_window_quick",
            _ => "snapshot",
        };
        let mut captured = None;
        let result = (|| -> Result<ComputerReport> {
            if !policy.authorize(&app.bundle_id, &app.name)? {
                self.pending_app = Some((app.bundle_id.clone(), app.name.clone()));
                return Ok(ComputerReport {
                    gate: Some(ComputerGate::ApprovalRequired {
                        target_ref: app.bundle_id.clone(),
                        label: app.name.clone(),
                        reason: format!(
                            "Allow {} ({}) until revoked? High-risk approvals are separate.",
                            app.name, app.bundle_id
                        ),
                    }),
                    ..Default::default()
                });
            }
            if policy
                .approvals
                .iter()
                .any(|a| a.bundle_id == app.bundle_id)
            {
                crate::engine_save(path, policy)?;
            }
            ensure!(authorized(), "computer access revoked");
            self.session.set_strict_high_risk(
                policy.config.strict_high_risk || self.owner.origin != Origin::Local,
            );
            match op {
                Op::ComputerSnapshot { full, .. } => self.session.snapshot(full),
                Op::ComputerAct { step, full, .. } => {
                    self.session
                        .batch_guarded(&[step], full, permit, authorized)
                }
                Op::ComputerBatch { steps, full, .. } => {
                    self.session.batch_guarded(&steps, full, permit, authorized)
                }
                Op::ComputerScreenshot {
                    target_ref, roi, ..
                } => self.session.capture_screenshot(target_ref.as_deref(), roi),
                Op::ComputerCaptureWindowQuick { .. } => {
                    captured = Some(self.session.capture_window_quick()?);
                    Ok(ComputerReport::default())
                }
                _ => bail!("not a window operation"),
            }
        })();
        if policy.config.action_logging {
            let outcome = match &result {
                Ok(r) if matches!(r.gate, Some(ComputerGate::ApprovalRequired { .. })) => {
                    "approval_required"
                }
                Ok(r) if r.gate.is_some() => "blocked",
                Ok(r) if r.error.is_none() => "ok",
                _ => "error",
            };
            let saved_tokens = result
                .as_ref()
                .map_or(0, |r| r.raw_ax_tokens.saturating_sub(r.emitted_tokens));
            log.push(ComputerActionLogEntry {
                timestamp_ms: now_ms(),
                bundle_id: app.bundle_id,
                window_title: window.title,
                action_summary: summary.into(),
                outcome: outcome.into(),
                saved_tokens,
            });
        }
        let report = result?;
        let app_prompt = self.pending_app.is_some();
        self.last = Instant::now();
        let event = if let Some(ComputerGate::ApprovalRequired {
            label,
            target_ref,
            reason,
        }) = &report.gate
        {
            let gate = crate::mobile_pairing::Gate::new(
                self.id,
                format!("Computer {target_ref}: {label}"),
                reason.clone(),
                vec![
                    PermissionOption {
                        id: if app_prompt { "app" } else { "once" }.into(),
                        label: if app_prompt {
                            "Approve app until revoked"
                        } else {
                            "Allow once"
                        }
                        .into(),
                        kind: if app_prompt {
                            PermissionKind::AllowSession
                        } else {
                            PermissionKind::AllowOnce
                        },
                    },
                    PermissionOption {
                        id: "deny".into(),
                        label: "Deny".into(),
                        kind: PermissionKind::Deny,
                    },
                ],
            );
            let event = gate.event.clone();
            self.pending = Some(gate);
            Some((self.owner.thread.unwrap_or(self.id), event))
        } else {
            None
        };
        Ok(Reply {
            captured,
            session: Some(self.id),
            report,
            event,
        })
    }
}
impl ComputerSessionManager {
    pub(super) async fn approvals(
        &self,
        epoch: u64,
    ) -> Result<Vec<negiko_protocol::PendingApprovalSummary>> {
        let desktop = self.desktop.clone();
        Ok(tokio::task::spawn_blocking(move || {
            desktop
                .lock()
                .unwrap()
                .slots
                .iter()
                .filter_map(|s| {
                    if (s.owner.origin == Origin::Hub && s.owner.epoch != epoch)
                        || s.last.elapsed()
                            >= Duration::from_secs(if s.pending_app.is_some() { 60 } else { 300 })
                    {
                        return None;
                    }
                    Some(s.pending.as_ref()?.summary("computer"))
                })
                .collect()
        })
        .await?)
    }
    pub(crate) fn new(path: Option<std::path::PathBuf>) -> Result<Self> {
        let policy = crate::engine_load(path.as_deref())?;
        Ok(Self {
            desktop: Arc::new(Mutex::new(Desktop {
                path,
                policy,
                ..Default::default()
            })),
        })
    }
    /// Dedicated manager for one trusted-local stdio connection. There is no
    /// conversion from any tool name/argument to an operator decision.
    pub async fn tool(&self, name: &str, args: Value) -> Result<(Option<Uuid>, ComputerReport)> {
        let owner = Owner {
            origin: Origin::Local,
            thread: None,
            epoch: 0,
        };
        let reply = self.run(owner, tool_op(name, args)?, || true).await?;
        Ok((reply.session, reply.report))
    }
    async fn run(
        &self,
        owner: Owner,
        op: Op,
        allowed: impl Fn() -> bool + Send + 'static,
    ) -> Result<Reply> {
        let desktop = self.desktop.clone();
        let stop = CancellationToken::new();
        let _cancel = stop.clone().drop_guard();
        tokio::task::spawn_blocking(move || {
            let mut desktop = desktop
                .try_lock()
                .map_err(|_| anyhow::anyhow!("computer busy"))?;
            let authorized = || allowed() && !stop.is_cancelled();
            ensure!(authorized(), "computer access revoked");
            desktop.slots.retain(|s| {
                s.last.elapsed() < Duration::from_secs(300)
                    && (s.owner.origin == Origin::Local || s.owner.epoch == owner.epoch)
            });
            let result = Self::dispatch(&mut desktop, owner, op, authorized);
            ensure!(authorized(), "computer access revoked");
            match result {
                Err(e) if negiko_computer::gate_for(&e).is_some() => Ok(Reply {
                    report: ComputerReport {
                        gate: negiko_computer::gate_for(&e),
                        ..Default::default()
                    },
                    ..Default::default()
                }),
                other => other,
            }
        })
        .await?
    }
    fn dispatch(
        desktop: &mut Desktop,
        owner: Owner,
        op: Op,
        authorized: impl Fn() -> bool,
    ) -> Result<Reply> {
        let Desktop {
            slots,
            policy,
            path,
            log,
        } = desktop;
        let mut reply = Reply::default();
        match op {
            Op::ComputerDoctor => reply.report.doctor = Some(negiko_computer::doctor()),
            Op::ComputerListApps => reply.report.apps = Some(negiko_computer::list_apps()?),
            Op::ComputerLaunchApp { bundle_id } => {
                reply.report.apps = Some(vec![negiko_computer::launch_background(&bundle_id)?])
            }
            Op::ComputerSnapshot { pid, window_id, .. }
            | Op::ComputerCaptureWindowQuick { pid, window_id } => {
                if let Some(s) = slots
                    .iter_mut()
                    .find(|s| s.owner == owner && s.pid == pid && s.window == window_id)
                {
                    return s.operate(op, authorized, policy, path.as_deref(), log);
                }
                ensure!(slots.len() < 16, "computer session limit reached");
                let mut slot = Slot {
                    id: Uuid::new_v4(),
                    owner,
                    pid,
                    window: window_id,
                    last: Instant::now(),
                    session: ComputerSession::new(pid, window_id),
                    pending_app: None,
                    pending: None,
                    grant: None,
                };
                reply = slot.operate(op, authorized, policy, path.as_deref(), log)?;
                if reply.captured.is_none()
                    && (reply.report.gate.is_none() || slot.pending_app.is_some())
                {
                    slots.push(slot)
                } else {
                    reply.session = None
                }
            }
            Op::ComputerDecide {
                session_id,
                request_id,
                allow,
            } => {
                ensure!(
                    owner.origin == Origin::Local && owner.thread.is_none(),
                    "local operator required"
                );
                let slot = slots
                    .iter_mut()
                    .find(|s| {
                        s.id == session_id && s.pending.as_ref().is_some_and(|g| g.id == request_id)
                    })
                    .context("unknown computer decision")?;
                slot.pending = None;
                let app = slot.pending_app.take();
                let app_prompt = app.is_some();
                if let Some((bundle, name)) = app {
                    if allow {
                        ensure!(
                            slot.last.elapsed() < Duration::from_secs(60),
                            "expired application decision"
                        );
                        let mut next = policy.clone();
                        next.grant(bundle, name)?;
                        crate::engine_save(path.as_deref(), &next)?;
                        *policy = next;
                    }
                } else {
                    slot.grant = slot.session.decide(allow)?;
                }
                reply.event = Some((
                    slot.owner.thread.unwrap_or(session_id),
                    UnifiedEvent::PermissionResolved {
                        request_id: request_id.to_string(),
                        chosen_option_id: if !allow {
                            "deny"
                        } else if app_prompt {
                            "app"
                        } else {
                            "once"
                        }
                        .into(),
                        decided_by: "local".into(),
                    },
                ));
            }
            Op::ComputerClose { session_id } => {
                let i = slots
                    .iter()
                    .position(|s| s.id == session_id && s.owner == owner)
                    .context("unknown computer session")?;
                slots.swap_remove(i);
                reply.session = Some(session_id);
                reply.report.text = "closed".into();
            }
            Op::ComputerAct { session_id, .. }
            | Op::ComputerBatch { session_id, .. }
            | Op::ComputerScreenshot { session_id, .. } => {
                return slots
                    .iter_mut()
                    .find(|s| s.id == session_id && s.owner == owner)
                    .context("unknown computer session")?
                    .operate(op, authorized, policy, path.as_deref(), log);
            }
            _ => bail!("invalid computer request"),
        }
        Ok(reply)
    }
}
impl NodeHandle {
    pub(crate) async fn computer_request(&self, origin: Origin, id: &str, op: Op) -> Result<Op> {
        if matches!(
            op,
            Op::ComputerConfigGet
                | Op::ComputerConfigSet { .. }
                | Op::ComputerApprovalGrant { .. }
                | Op::ComputerApprovalRevoke { .. }
                | Op::ComputerOpenPrivacy { .. }
                | Op::ComputerCaptureWindowQuick { .. }
                | Op::ComputerActionLogQuery
        ) {
            ensure!(
                origin == Origin::Local,
                "computer settings and quick capture are local only"
            );
            match op {
                Op::ComputerOpenPrivacy { pane } => {
                    open_privacy(&pane)?;
                    return Ok(Op::Ack);
                }
                Op::ComputerCaptureWindowQuick { .. } => (),
                _ => {
                    return self
                        .0
                        .computers
                        .desktop
                        .try_lock()
                        .map_err(|_| anyhow::anyhow!("computer busy"))?
                        .settings(op);
                }
            }
        }
        let policy = self.0.policy.subscribe();
        let initial = *policy.borrow();
        ensure!(
            origin == Origin::Local
                || (initial.mode == SecurityMode::FullTrust
                    && !matches!(op, Op::ComputerDecide { .. })),
            "computer access requires a local operator or FullTrust; decisions are local only"
        );
        let (thread, op) = match op {
            Op::BotComputerToolCall {
                thread_id,
                name,
                arguments,
            } => {
                if name == "activate_tool_group" {
                    ensure!(arguments["group"] == "computer", "unknown group");
                    return Ok(Op::Ack);
                }
                (Some(thread_id), tool_op(&name, arguments)?)
            }
            _ => (None, op),
        };
        let decision = matches!(op, Op::ComputerDecide { .. });
        let owner = Owner {
            origin,
            thread,
            epoch: initial.computer_epoch,
        };
        let started = Instant::now();
        let reply = self
            .0
            .computers
            .run(owner, op, move || {
                origin == Origin::Local
                    || (!policy.has_changed().unwrap_or(true)
                        && policy.borrow().mode == SecurityMode::FullTrust)
            })
            .await?;
        if let Some((thread_id, event)) = reply.event {
            self.0
                .bus
                .scoped(Origin::Local)
                .emit(id, Op::BotEvent { thread_id, event });
        }
        if let Some(captured) = reply.captured {
            return Ok(captured);
        }
        if decision {
            return Ok(Op::Ack);
        }
        if reply.report.raw_ax_tokens != 0 {
            let ledger = TokenSavingsLedger::default();
            ledger.record_source(
                "computer_snapshot",
                reply.report.raw_ax_tokens,
                reply.report.emitted_tokens,
                false,
                started.elapsed().as_micros() as u64,
            );
            self.0
                .savings
                .record(thread.or(reply.session), ledger.snapshot())
                .await;
        }
        Ok(Op::ComputerOutput {
            session_id: reply.session,
            output: Box::new(reply.report),
        })
    }
}

fn open_privacy(pane: &str) -> Result<()> {
    let section = match pane {
        "accessibility" => "Privacy_Accessibility",
        "screen_recording" => "Privacy_ScreenCapture",
        _ => bail!("unknown privacy pane"),
    };
    #[cfg(target_os = "macos")]
    {
        let mut child = std::process::Command::new("/usr/bin/open")
            .arg(format!(
                "x-apple.systempreferences:com.apple.preference.security?{section}"
            ))
            .spawn()?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    bail!("{section} requires macOS")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Packet, config::NodeConfig};
    use negiko_computer::{
        AxNode, AxTree, ComputerStep, DesktopAppInfo, MockDesktopBackend, Rect, WindowSummary,
    };
    #[tokio::test]
    async fn new_app_prompts_before_capture_and_again_after_revocation() -> Result<()> {
        let node = NodeHandle::new(NodeConfig::default())?;
        let mut local = node.subscribe();
        let pid = std::process::id() + 1;
        let mock = MockDesktopBackend::new(AxTree::new(
            DesktopAppInfo {
                pid,
                bundle_id: "org.example.notes".into(),
                name: "Notes".into(),
                ..Default::default()
            },
            WindowSummary {
                window_id: 42,
                title: "Notes Window".into(),
                onscreen: true,
                bounds: Rect {
                    x: 0,
                    y: 0,
                    w: 28,
                    h: 42,
                },
            },
            vec![AxNode {
                role: "AXWindow".into(),
                ..Default::default()
            }],
        ));
        let session_id = Uuid::new_v4();
        node.0.computers.desktop.lock().unwrap().slots.push(Slot {
            pending_app: None,
            id: session_id,
            owner: Owner {
                origin: Origin::Local,
                thread: None,
                epoch: 0,
            },
            pid,
            window: 42,
            last: Instant::now(),
            session: ComputerSession::with_mock(mock),
            pending: None,
            grant: None,
        });
        let call = |op| node.computer_request(Origin::Local, "", op);
        let quick = Op::ComputerCaptureWindowQuick { pid, window_id: 42 };
        assert!(
            matches!(call(quick.clone()).await?,Op::ComputerOutput{output,..} if matches!(output.gate,Some(ComputerGate::ApprovalRequired{..})) && output.png_base64.is_none())
        );
        let Packet::Control(frame) = local.try_recv()? else {
            panic!()
        };
        let Op::BotEvent {
            event:
                UnifiedEvent::PermissionRequired {
                    request_id,
                    session_id: id,
                    ..
                },
            ..
        } = frame.payload
        else {
            panic!()
        };
        assert_eq!(id, session_id);
        assert_eq!(
            call(Op::ComputerDecide {
                session_id,
                request_id: request_id.parse()?,
                allow: true
            })
            .await?,
            Op::Ack
        );
        assert!(matches!(
            call(quick.clone()).await?,
            Op::ComputerWindowCaptured {
                width: 28,
                height: 42,
                ..
            }
        ));
        assert!(
            matches!(call(Op::ComputerConfigGet).await?,Op::ComputerConfigState{approvals,..} if approvals[0].last_used_at_ms.is_some())
        );
        let Op::ComputerActionLog { entries } = call(Op::ComputerActionLogQuery).await? else {
            panic!()
        };
        assert_eq!(entries[0].action_summary, "capture_window_quick");
        assert_eq!(entries[0].outcome, "ok");
        assert_eq!(entries[1].outcome, "approval_required");
        call(Op::ComputerApprovalRevoke {
            bundle_id: "org.example.notes".into(),
        })
        .await?;
        assert!(
            matches!(call(quick).await?,Op::ComputerOutput{output,..} if matches!(output.gate,Some(ComputerGate::ApprovalRequired{..})))
        );
        Ok(())
    }
    #[tokio::test]
    async fn hub_approval_is_visible_and_redeemable_only_locally() -> Result<()> {
        let node = NodeHandle::new(NodeConfig {
            security_mode: SecurityMode::FullTrust,
            ..Default::default()
        })?;
        let mut local = node.subscribe();
        let mut remote = node.0.bus.hub.as_ref().unwrap().subscribe();
        let pid = std::process::id() + 1;
        let bounds = Rect {
            x: 0,
            y: 0,
            w: 100,
            h: 100,
        };
        let mock = MockDesktopBackend::new(AxTree::new(
            DesktopAppInfo {
                pid,
                bundle_id: "org.example.notes".into(),
                name: "Notes".into(),
                ..Default::default()
            },
            WindowSummary {
                window_id: 1,
                onscreen: true,
                bounds,
                ..Default::default()
            },
            vec![AxNode {
                role: "AXButton".into(),
                title: "Delete Note".into(),
                bounds,
                ..Default::default()
            }],
        ));
        let mut session = ComputerSession::with_mock(mock.clone());
        session.snapshot(true)?;
        let session_id = Uuid::new_v4();
        node.0
            .computers
            .desktop
            .lock()
            .unwrap()
            .policy
            .grant("org.example.notes".into(), "Notes".into())?;
        node.0.computers.desktop.lock().unwrap().slots.push(Slot {
            pending_app: None,
            id: session_id,
            owner: Owner {
                origin: Origin::Hub,
                thread: None,
                epoch: 0,
            },
            pid,
            window: 1,
            last: Instant::now(),
            session,
            pending: None,
            grant: None,
        });
        let act = Op::ComputerAct {
            session_id,
            step: ComputerStep::Click {
                target_ref: "@c1".into(),
                double: false,
                secondary: false,
            },
            full: false,
        };
        assert!(
            node.computer_request(Origin::Local, "", act.clone())
                .await
                .is_err()
        );
        node.computer_request(Origin::Hub, "", act.clone()).await?;
        assert!(mock.actions().is_empty());
        let Packet::Control(frame) = local.try_recv()? else {
            panic!()
        };
        let Op::BotEvent {
            event: UnifiedEvent::PermissionRequired { request_id, .. },
            ..
        } = frame.payload
        else {
            panic!()
        };
        let decide = Op::ComputerDecide {
            session_id,
            request_id: request_id.parse()?,
            allow: true,
        };
        assert!(
            node.computer_request(Origin::Hub, "", decide.clone())
                .await
                .is_err()
        );
        assert_eq!(
            node.computer_request(Origin::Local, "", decide.clone())
                .await?,
            Op::Ack
        );
        assert!(
            node.computer_request(Origin::Local, "", decide)
                .await
                .is_err()
        );
        assert!(remote.try_recv().is_err());
        node.computer_request(Origin::Hub, "", act.clone()).await?;
        node.computer_request(Origin::Hub, "", act.clone()).await?;
        assert_eq!(mock.actions().len(), 1);

        // The second click raised a fresh, real ComputerGate. Redeem that
        // prompt over the signed path without weakening raw ComputerDecide.
        use base64::{Engine, engine::general_purpose::STANDARD};
        use ed25519_dalek::{Signer, SigningKey};
        let local = |op| node.mobile_request(Origin::Local, "", op);
        let remote = |op| node.mobile_request(Origin::Hub, "", op);
        let Op::MobileApprovalsState { items } = remote(Op::MobilePendingApprovals).await? else {
            panic!()
        };
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].kind, "computer");
        let request_id = items[0].request_id.clone();
        let key = SigningKey::from_bytes(&[13; 32]);
        let Op::MobilePairTicket { ticket_id, pin, .. } = local(Op::MobilePairCreate).await? else {
            panic!()
        };
        let Op::MobilePairClaimed { device_id, .. } = remote(Op::MobilePairClaim {
            ticket_id,
            pin,
            device_name: "phone".into(),
            platform: "android".into(),
            ed25519_pubkey_b64: STANDARD.encode(key.verifying_key().to_bytes()),
            x25519_pubkey_b64: STANDARD.encode(
                x25519_dalek::PublicKey::from(&x25519_dalek::StaticSecret::from([42; 32]))
                    .as_bytes(),
            ),
        })
        .await?
        else {
            panic!()
        };
        let timestamp_ms = chrono::Utc::now().timestamp_millis();
        let message = format!(
            "negiko-mobile-approve-v1:{device_id}:computer:{session_id}:{request_id}:once:{timestamp_ms}"
        );
        let signed = Op::MobileDecide {
            device_id: device_id.clone(),
            kind: "computer".into(),
            session_id: session_id.to_string(),
            request_id,
            choice: "once".into(),
            timestamp_ms,
            signature_b64: STANDARD.encode(key.sign(message.as_bytes()).to_bytes()),
        };
        assert!(remote(signed.clone()).await.is_err());
        local(Op::MobileDeviceUpdate {
            device_id,
            can_approve_high_risk: true,
        })
        .await?;
        assert_eq!(remote(signed.clone()).await?, Op::Ack);
        assert!(remote(signed).await.is_err());
        assert!(
            matches!(remote(Op::MobilePendingApprovals).await?, Op::MobileApprovalsState { items } if items.is_empty())
        );
        node.computer_request(Origin::Hub, "", act).await?;
        assert_eq!(mock.actions().len(), 2);
        Ok(())
    }
}
