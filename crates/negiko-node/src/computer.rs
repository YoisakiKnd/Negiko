//! One serial native lane per node. Only compact snapshots survive a call.
//! Decisions are delivered to local operators, never via the model catalog.
use crate::{NodeHandle, Origin};
use anyhow::{Context, Result, bail, ensure};
use negiko_computer::{ComputerGate, ComputerReport, ComputerSession, OperatorDecision};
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
    pending: Option<Uuid>,
    grant: Option<OperatorDecision>,
}
#[derive(Default)]
pub struct ComputerSessionManager {
    slots: Arc<Mutex<Vec<Slot>>>,
}
#[derive(Default)]
struct Reply {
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
    fn operate(&mut self, op: Op, authorized: impl Fn() -> bool) -> Result<Reply> {
        let permit = self.grant.take();
        self.pending = None;
        let report = match op {
            Op::ComputerSnapshot { full, .. } => self.session.snapshot(full)?,
            Op::ComputerAct { step, full, .. } => {
                self.session
                    .batch_guarded(&[step], full, permit, authorized)?
            }
            Op::ComputerBatch { steps, full, .. } => self
                .session
                .batch_guarded(&steps, full, permit, authorized)?,
            Op::ComputerScreenshot {
                target_ref, roi, ..
            } => self
                .session
                .capture_screenshot(target_ref.as_deref(), roi)?,
            _ => bail!("not a window operation"),
        };
        self.last = Instant::now();
        let event = if let Some(ComputerGate::ApprovalRequired {
            label,
            target_ref,
            reason,
        }) = &report.gate
        {
            let request = Uuid::new_v4();
            self.pending = Some(request);
            Some((
                self.owner.thread.unwrap_or(self.id),
                UnifiedEvent::PermissionRequired {
                    request_id: request.to_string(),
                    session_id: self.id,
                    title: format!("Computer {target_ref}: {label}"),
                    detail: reason.clone(),
                    options: vec![
                        PermissionOption {
                            id: "once".into(),
                            label: "Allow once".into(),
                            kind: PermissionKind::AllowOnce,
                        },
                        PermissionOption {
                            id: "deny".into(),
                            label: "Deny".into(),
                            kind: PermissionKind::Deny,
                        },
                    ],
                },
            ))
        } else {
            None
        };
        Ok(Reply {
            session: Some(self.id),
            report,
            event,
        })
    }
}
impl ComputerSessionManager {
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
        let slots = self.slots.clone();
        let stop = CancellationToken::new();
        let _cancel = stop.clone().drop_guard();
        tokio::task::spawn_blocking(move || {
            let mut slots = slots
                .try_lock()
                .map_err(|_| anyhow::anyhow!("computer busy"))?;
            let authorized = || allowed() && !stop.is_cancelled();
            ensure!(authorized(), "computer access revoked");
            slots.retain(|s| {
                s.last.elapsed() < Duration::from_secs(300)
                    && (s.owner.origin == Origin::Local || s.owner.epoch == owner.epoch)
            });
            let result = Self::dispatch(&mut slots, owner, op, authorized);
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
        slots: &mut Vec<Slot>,
        owner: Owner,
        op: Op,
        authorized: impl Fn() -> bool,
    ) -> Result<Reply> {
        let mut reply = Reply::default();
        match op {
            Op::ComputerDoctor => reply.report.doctor = Some(negiko_computer::doctor()),
            Op::ComputerListApps => reply.report.apps = Some(negiko_computer::list_apps()?),
            Op::ComputerLaunchApp { bundle_id } => {
                reply.report.apps = Some(vec![negiko_computer::launch_background(&bundle_id)?])
            }
            Op::ComputerSnapshot { pid, window_id, .. } => {
                if let Some(s) = slots
                    .iter_mut()
                    .find(|s| s.owner == owner && s.pid == pid && s.window == window_id)
                {
                    return s.operate(op, authorized);
                }
                ensure!(slots.len() < 16, "computer session limit reached");
                let mut slot = Slot {
                    id: Uuid::new_v4(),
                    owner,
                    pid,
                    window: window_id,
                    last: Instant::now(),
                    session: ComputerSession::new(pid, window_id),
                    pending: None,
                    grant: None,
                };
                reply = slot.operate(op, authorized)?;
                if reply.report.gate.is_none() {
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
                    .find(|s| s.id == session_id && s.pending == Some(request_id))
                    .context("unknown computer decision")?;
                slot.pending = None;
                slot.grant = slot.session.decide(allow)?;
                reply.event = Some((
                    slot.owner.thread.unwrap_or(session_id),
                    UnifiedEvent::PermissionResolved {
                        request_id: request_id.to_string(),
                        chosen_option_id: if allow { "once" } else { "deny" }.into(),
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
                    .operate(op, authorized);
            }
            _ => bail!("invalid computer request"),
        }
        Ok(reply)
    }
}
impl NodeHandle {
    pub(crate) async fn computer_request(&self, origin: Origin, id: &str, op: Op) -> Result<Op> {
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
        if decision {
            return Ok(Op::Ack);
        }
        if reply.report.raw_ax_tokens != 0 {
            let ledger = TokenSavingsLedger::default();
            ledger.record_tool(
                reply.report.raw_ax_tokens,
                reply.report.emitted_tokens,
                false,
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Packet, config::NodeConfig};
    use negiko_computer::{
        AxNode, AxTree, ComputerStep, DesktopAppInfo, MockDesktopBackend, Rect, WindowSummary,
    };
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
        node.0.computers.slots.lock().unwrap().push(Slot {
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
        node.computer_request(Origin::Hub, "", act).await?;
        assert_eq!(mock.actions().len(), 1);
        Ok(())
    }
}
