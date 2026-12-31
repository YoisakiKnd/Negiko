use crate::{DesktopAppInfo, Rect, WindowSummary};
use anyhow::{Result, ensure};
use serde::Serialize;
pub(crate) const LIMIT: usize = 1500;

/// Parent-before-child form. No process-local pointers survive a native read.
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct AxNode {
    pub parent: Option<usize>,
    pub role: String,
    pub identifier: String,
    pub title: String,
    pub value: String,
    pub bounds: Rect,
    pub disabled: bool,
    pub focused: bool,
    pub selected: bool,
    pub checked: Option<bool>,
    pub hidden: bool,
    pub expanded: bool,
    pub menu_count: usize,
    pub default_button: bool,
    pub secure: bool,
}
#[derive(Clone, Debug, Serialize)]
pub struct AxTree {
    pub app: DesktopAppInfo,
    pub window: WindowSummary,
    pub nodes: Vec<AxNode>,
    pub truncated: bool,
}
impl AxTree {
    pub fn new(app: DesktopAppInfo, window: WindowSummary, nodes: Vec<AxNode>) -> Self {
        Self {
            app,
            window,
            nodes,
            truncated: false,
        }
    }
    pub(crate) fn validate(&self, pid: u32, window: u32) -> Result<()> {
        ensure!(
            pid == self.app.pid && self.window.window_id == window && window != 0,
            "wrong target"
        );
        crate::gate::app(&self.app)?;
        crate::gate::window_title(&self.window.title)?;
        for node in &self.nodes {
            if matches!(node.role.as_str(), "AXWindow" | "AXSheet" | "AXDialog") {
                crate::gate::window_title(&node.title)?;
            }
        }
        ensure!(
            self.window.onscreen && area(self.window.bounds) > 0,
            "window minimized or offscreen"
        );
        ensure!(self.nodes.len() <= LIMIT, "AX node limit exceeded");
        ensure!(
            self.nodes
                .iter()
                .enumerate()
                .all(|(i, n)| n.parent.is_none_or(|p| p < i)),
            "invalid AX hierarchy"
        );
        Ok(())
    }
}
pub(crate) struct Frame {
    pub tree: AxTree,
    #[cfg(target_os = "macos")]
    pub native: Option<crate::macos::Handles>,
}
pub(crate) fn area(b: Rect) -> u64 {
    u64::from(b.w) * u64::from(b.h)
}
pub(crate) fn intersect(a: Rect, b: Rect) -> Option<Rect> {
    let x = a.x.max(b.x);
    let y = a.y.max(b.y);
    let right =
        a.x.saturating_add_unsigned(a.w)
            .min(b.x.saturating_add_unsigned(b.w));
    let bottom =
        a.y.saturating_add_unsigned(a.h)
            .min(b.y.saturating_add_unsigned(b.h));
    (right > x && bottom > y).then(|| Rect {
        x,
        y,
        w: right.abs_diff(x),
        h: bottom.abs_diff(y),
    })
}
pub(crate) fn near(a: Rect, b: Rect) -> bool {
    a.x.abs_diff(b.x) <= 4
        && a.y.abs_diff(b.y) <= 4
        && a.w.abs_diff(b.w) <= 4
        && a.h.abs_diff(b.h) <= 4
}
