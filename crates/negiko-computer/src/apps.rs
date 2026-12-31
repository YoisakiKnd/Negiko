use crate::{DesktopAppInfo, gate};
use anyhow::{Result, ensure};

pub fn list_apps() -> Result<Vec<DesktopAppInfo>> {
    #[cfg(target_os = "macos")]
    {
        crate::macos::list_apps()
    }
    #[cfg(not(target_os = "macos"))]
    {
        anyhow::bail!("native app discovery requires macOS")
    }
}

pub fn validate_bundle(bundle_id: &str) -> Result<()> {
    ensure!(
        bundle_id.len() <= 255
            && bundle_id.contains('.')
            && bundle_id.split('.').all(|part| {
                part.starts_with(|ch: char| ch.is_ascii_alphanumeric())
                    && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            }),
        "invalid bundle ID"
    );
    gate::allowed_name(bundle_id)
}
pub fn launch_background(bundle_id: &str) -> Result<DesktopAppInfo> {
    validate_bundle(bundle_id)?;
    #[cfg(target_os = "macos")]
    {
        crate::macos::launch(bundle_id)
    }
    #[cfg(not(target_os = "macos"))]
    {
        anyhow::bail!("native launch requires macOS")
    }
}
