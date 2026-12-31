//! The unpacked bundle has no remote assets. Atomic replacement avoids following
//! stale file symlinks, and the secret is private even while being written.
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

fn write(dir: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    file.write_all(bytes)?;
    file.persist(dir.join(name))?;
    Ok(())
}
pub(crate) fn export(dir: &Path, port: u16, token: &str) -> Result<()> {
    fs::create_dir_all(dir)?;
    ensure!(
        fs::symlink_metadata(dir)?.is_dir(),
        "unsafe extension directory"
    );
    macro_rules! bundle {
        ($($name:literal),*) => {
            $(write(dir, $name, include_bytes!(concat!("../extension/", $name)))?;)*
        };
    }
    bundle!(
        "manifest.json",
        "popup.html",
        "popup.js",
        "background.js",
        "icon16.png",
        "icon32.png",
        "icon48.png",
        "icon128.png"
    );
    write(
        dir,
        "config.json",
        &serde_json::to_vec(&serde_json::json!({"port":port,"token":token}))?,
    )
}
pub(crate) fn launch(dir: &Path, executable: Option<PathBuf>) -> Result<()> {
    let exe = executable
        .or_else(crate::discover)
        .context("no Chromium browser installed")?;
    let profile = tempfile::Builder::new().prefix("negiko-relay-").tempdir()?;
    let mut child = Command::new(exe)
        .arg(format!("--user-data-dir={}", profile.path().display()))
        .arg(format!("--load-extension={}", dir.display()))
        .args([
            "--no-first-run",
            "--no-default-browser-check",
            "about:blank",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
        drop(profile);
    });
    Ok(())
}
