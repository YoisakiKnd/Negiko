#![cfg_attr(target_os = "macos", deny(unsafe_code))]
#![cfg_attr(not(target_os = "macos"), forbid(unsafe_code))]
//! Window-bound ComputerUse. Only the private macOS adapter handles OS objects.
mod actions;
mod apps;
mod ax_tree;
mod capture;
mod collapse;
mod diff;
mod doctor;
mod gate;
#[cfg(any(target_os = "linux", test))]
mod linux;
#[cfg(any(target_os = "windows", test))]
mod windows;
#[cfg(target_os = "linux")]
use linux as native;
#[cfg(target_os = "macos")]
use macos as native;
#[cfg(target_os = "windows")]
use windows as native;
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod macos;
mod mock;
pub mod policy;

use anyhow::{Context, Result, ensure};
pub use apps::{launch_background, list_apps};
use ax_tree::Frame;
pub use ax_tree::{AxNode, AxTree};
use base64::{Engine, engine::general_purpose::STANDARD};
use collapse::Snapshot;
pub use doctor::doctor;
pub use gate::OperatorDecision;
use gate::{Block, Pending};
pub use mock::MockDesktopBackend;
pub use negiko_protocol::{
    ComputerDoctorReport, ComputerGate, ComputerRect as Rect, ComputerReport, ComputerStep,
    DesktopAppInfo, WindowSummary,
};
use uuid::Uuid;

pub fn gate_for(error: &anyhow::Error) -> Option<ComputerGate> {
    error.downcast_ref::<Block>().map(|b| b.0.clone())
}
fn structured(result: Result<ComputerReport>, completed: usize) -> Result<ComputerReport> {
    match result {
        Err(e) if e.is::<Block>() => Ok(ComputerReport {
            gate: gate_for(&e),
            completed_steps: completed,
            ..Default::default()
        }),
        other => other,
    }
}

/// A session owns only compact semantic data; native elements are acquired and
/// released on the same thread for *each* operation. Never persist an AX pointer.
pub struct ComputerSession {
    pid: u32,
    window: u32,
    // An authorization is valid for the immediately following call only.
    approval_epoch: Uuid,
    mock: Option<MockDesktopBackend>,
    baseline: Option<Snapshot>,
    next: u64,
    pending: Option<Pending>,
    identity: Option<(String, String)>,
    strict_high_risk: bool,
}
impl ComputerSession {
    pub fn new(pid: u32, window_id: u32) -> Self {
        Self {
            pid,
            window: window_id,
            approval_epoch: Uuid::new_v4(),
            mock: None,
            baseline: None,
            next: 0,
            pending: None,
            identity: None,
            strict_high_risk: true,
        }
    }
    pub fn with_mock(mock: MockDesktopBackend) -> Self {
        let tree = mock.tree();
        Self {
            mock: Some(mock),
            ..Self::new(tree.app.pid, tree.window.window_id)
        }
    }
    pub fn set_strict_high_risk(&mut self, strict: bool) {
        self.strict_high_risk = strict;
    }
    /// Pin the same PID, app and window checked by the host before any AX operation.
    pub fn target(&mut self) -> Result<(DesktopAppInfo, WindowSummary)> {
        gate::pid(self.pid)?;
        let (app, window) = if let Some(mock) = &self.mock {
            let tree = mock.tree();
            tree.validate(self.pid, self.window)?;
            (tree.app, tree.window)
        } else {
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            {
                (
                    native::identify(self.pid)?,
                    native::window(self.pid, self.window)?,
                )
            }
            #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
            {
                return Err(Block(ComputerGate::UnsupportedPlatform {
                    guidance: doctor().guidance,
                })
                .into());
            }
        };
        self.pin(&app)?;
        Ok((app, window))
    }
    fn pin(&mut self, app: &DesktopAppInfo) -> Result<()> {
        let now = (app.bundle_id.clone(), app.name.clone());
        ensure!(
            self.identity.as_ref().is_none_or(|v| v == &now),
            "application identity changed"
        );
        self.identity = Some(now);
        Ok(())
    }
    fn read(&mut self) -> Result<(Frame, Snapshot)> {
        gate::pid(self.pid)?;
        let frame = if let Some(mock) = &self.mock {
            Frame {
                tree: mock.tree(),
                #[cfg(target_os = "macos")]
                native: None,
            }
        } else {
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            {
                native::read(self.pid, self.window)?
            }
            #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
            {
                return Err(Block(ComputerGate::UnsupportedPlatform {
                    guidance: doctor().guidance,
                })
                .into());
            }
        };
        let tree = &frame.tree;
        tree.validate(self.pid, self.window)?;
        self.pin(&tree.app)?;
        let snapshot = collapse::collapse(tree, self.baseline.as_ref(), &mut self.next)?;
        Ok((frame, snapshot))
    }
    fn publish(&mut self, snapshot: Snapshot, full: bool) -> ComputerReport {
        let report = diff::render(if full { None } else { self.baseline.as_ref() }, &snapshot);
        self.baseline = Some(snapshot);
        report
    }
    pub fn snapshot(&mut self, full: bool) -> Result<ComputerReport> {
        self.pending = None;
        self.approval_epoch = Uuid::new_v4();
        let result = self.read().map(|(_, s)| self.publish(s, full));
        structured(result, 0)
    }
    /// Trusted operator only: mint one capability bound to the exact blocked
    /// step, session and semantic window state. Not a model tool.
    pub fn decide(&mut self, allow: bool) -> Result<Option<OperatorDecision>> {
        let p = self
            .pending
            .take()
            .context("no pending operator decision")?;
        Ok(allow.then(|| OperatorDecision::from_pending(p)))
    }
    pub fn act(
        &mut self,
        step: ComputerStep,
        full: bool,
        decision: Option<OperatorDecision>,
    ) -> Result<ComputerReport> {
        self.batch(&[step], full, decision)
    }
    pub fn batch(
        &mut self,
        steps: &[ComputerStep],
        full: bool,
        decision: Option<OperatorDecision>,
    ) -> Result<ComputerReport> {
        self.batch_guarded(steps, full, decision, || true)
    }
    /// The host can revoke in-flight work. This predicate can only add a veto.
    pub fn batch_guarded(
        &mut self,
        steps: &[ComputerStep],
        full: bool,
        mut decision: Option<OperatorDecision>,
        authorized: impl Fn() -> bool,
    ) -> Result<ComputerReport> {
        self.pending = None;
        let epoch = std::mem::replace(&mut self.approval_epoch, Uuid::new_v4());
        ensure!(
            (1..=16).contains(&steps.len()) && serde_json::to_vec(steps)?.len() <= 65536,
            "expected 1–16 steps, at most 64 KiB"
        );
        ensure!(self.baseline.is_some(), "snapshot required before actions");
        let mut completed = 0;
        let result = (|| {
            let mut error = None;
            let mut gate = None;
            for step in steps {
                ensure!(authorized(), "computer access revoked");
                let (frame, live) = self.read()?;
                let grant = decision.take();
                let result = (|| {
                    let target = actions::validate(step, self.baseline.as_ref().unwrap(), &live)?;
                    let index = target.map(|i| live.controls[i].index);
                    if let Some(i) = index {
                        ensure!(!frame.tree.nodes[i].disabled, "disabled control")
                    }
                    if matches!(step, ComputerStep::PressKey { .. })
                        && frame.tree.nodes.iter().any(|n| n.secure && n.focused)
                    {
                        return Err(gate::deny("protected input field"));
                    }
                    if self.strict_high_risk
                        && let Some(mut risk) = gate::risk(epoch, step, &live, target)?
                        && !grant.is_some_and(|g| g.allows(&risk))
                    {
                        risk.session = self.approval_epoch;
                        gate = Some(risk.gate.clone());
                        self.pending = Some(Pending::new(risk));
                        return Ok(());
                    }
                    ensure!(authorized(), "computer access revoked");
                    if let Some(mock) = &self.mock {
                        return mock.perform(&frame.tree, index, step);
                    }
                    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
                    {
                        native::perform(&frame, index, step)
                    }
                    #[cfg(not(any(
                        target_os = "macos",
                        target_os = "linux",
                        target_os = "windows"
                    )))]
                    {
                        anyhow::bail!("unsupported input platform")
                    }
                })();
                if let Err(e) = result {
                    if e.is::<Block>() {
                        return Err(e);
                    }
                    error = Some(e.to_string());
                    break;
                }
                if gate.is_some() {
                    break;
                }
                completed += 1;
            }
            ensure!(authorized(), "computer access revoked");
            let (_, s) = self.read()?;
            let mut report = self.publish(s, full);
            report.completed_steps = completed;
            report.error = error;
            report.gate = gate;
            Ok(report)
        })();
        // An action can close its window. Do not invite a retry of already
        // completed steps just because the final AX read then failed.
        match structured(result, completed) {
            Err(e) if completed > 0 => Ok(ComputerReport {
                completed_steps: completed,
                error: Some(e.to_string()),
                ..Default::default()
            }),
            other => other,
        }
    }
    pub fn capture_window_quick(&mut self) -> Result<negiko_protocol::ControlOp> {
        self.pending = None;
        self.approval_epoch = Uuid::new_v4();
        let (frame, _) = self.read()?;
        let win = &frame.tree.window;
        let region = Rect {
            x: 0,
            y: 0,
            ..win.bounds
        };
        let bytes = self.capture_frame(&frame, region)?;
        let header = png::Decoder::new(std::io::Cursor::new(&bytes)).read_info()?;
        let (width, height) = header.info().size();
        Ok(negiko_protocol::ControlOp::ComputerWindowCaptured {
            pid: self.pid,
            window_id: self.window,
            title: win.title.clone(),
            app_name: frame.tree.app.name.clone(),
            width,
            height,
            png_base64: STANDARD.encode(bytes),
        })
    }
    fn capture_frame(&self, frame: &Frame, region: Rect) -> Result<Vec<u8>> {
        ensure!(
            !frame.tree.nodes.iter().any(|n| n.secure),
            "window contains a protected field"
        );
        let bytes = if let Some(mock) = &self.mock {
            mock.capture(region)?
        } else {
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            {
                native::capture(frame, region)?
            }
            #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
            {
                anyhow::bail!("unsupported capture platform")
            }
        };

        Ok(bytes)
    }
    pub fn capture_screenshot(
        &mut self,
        target_ref: Option<&str>,
        roi: Option<Rect>,
    ) -> Result<ComputerReport> {
        self.pending = None;
        self.approval_epoch = Uuid::new_v4();
        let result = (|| {
            let (frame, live) = self.read()?;
            let region = actions::region(
                self.baseline
                    .as_ref()
                    .context("snapshot required before capture")?,
                &live,
                target_ref,
                roi,
            )?;
            let bytes = self.capture_frame(&frame, region)?;
            Ok(ComputerReport {
                png_base64: Some(STANDARD.encode(bytes)),
                ..Default::default()
            })
        })();
        structured(result, 0)
    }
}
