use crate::ComputerDoctorReport;
/// Permission preflight only. Never opens Settings or prompts for consent.
pub fn doctor() -> ComputerDoctorReport {
    #[cfg(target_os = "macos")]
    {
        crate::macos::doctor()
    }
    #[cfg(not(target_os = "macos"))]
    {
        ComputerDoctorReport {
            platform: std::env::consts::OS.into(),
            ax_trusted: false,
            window_capture_ready: false,
            guidance: "Native ComputerUse requires macOS.".into(),
        }
    }
}
