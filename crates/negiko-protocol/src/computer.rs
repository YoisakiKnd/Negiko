//! Window coordinates use global logical points; capture ROIs use window-local points.
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComputerDoctorReport {
    pub platform: String,
    pub ax_trusted: bool,
    pub window_capture_ready: bool,
    pub guidance: String,
}
#[derive(Default, Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ComputerRect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}
#[derive(Default, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowSummary {
    pub window_id: u32,
    pub title: String,
    pub bounds: ComputerRect,
    pub onscreen: bool,
}
#[derive(Default, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DesktopAppInfo {
    pub pid: u32,
    pub bundle_id: String,
    pub name: String,
    pub windows: Vec<WindowSummary>,
    pub frontmost: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum ComputerStep {
    Click {
        target_ref: String,
        #[serde(default)]
        double: bool,
        #[serde(default)]
        secondary: bool,
    },
    Fill {
        target_ref: String,
        value: String,
        #[serde(default)]
        append: bool,
    },
    SetValue {
        target_ref: String,
        numeric_value: f64,
    },
    PressKey {
        key_chord: String,
    },
    Scroll {
        #[serde(default)]
        target_ref: Option<String>,
        #[serde(default)]
        delta_x: i32,
        #[serde(default)]
        delta_y: i32,
    },
    Wait {
        delay_ms: u64,
    },
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ComputerGate {
    AxPermissionRequired {
        guidance: String,
    },
    WindowCaptureRequired {
        guidance: String,
    },
    ApprovalRequired {
        target_ref: String,
        label: String,
        reason: String,
    },
    TargetDenied {
        reason: String,
    },
    UnsupportedPlatform {
        guidance: String,
    },
}
#[derive(Default, Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ComputerReport {
    pub text: String,
    pub delta: bool,
    pub completed_steps: usize,
    pub raw_ax_tokens: u64,
    pub emitted_tokens: u64,
    pub ax_coverage_score: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gate: Option<ComputerGate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub png_base64: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doctor: Option<ComputerDoctorReport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apps: Option<Vec<DesktopAppInfo>>,
}
