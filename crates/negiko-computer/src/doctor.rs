use crate::ComputerDoctorReport;
/// Permission preflight only. Never opens Settings or prompts for consent.
pub fn doctor() -> ComputerDoctorReport {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        crate::native::doctor()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        ComputerDoctorReport {
            platform: std::env::consts::OS.into(),
            ax_trusted: false,
            window_capture_ready: false,
            guidance: "No native ComputerUse adapter for this operating system.".into(),
        }
    }
}
