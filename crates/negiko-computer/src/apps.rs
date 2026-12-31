use crate::{DesktopAppInfo, gate};
use anyhow::{Result, ensure};

pub fn list_apps() -> Result<Vec<DesktopAppInfo>> {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        crate::native::list_apps()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        anyhow::bail!("unsupported desktop platform")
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
        // Do not treat a bundle identifier as an arbitrary executable path.
        let app = list_apps()?
            .into_iter()
            .find(|a| a.bundle_id == bundle_id)
            .ok_or_else(|| {
                crate::Block(crate::ComputerGate::UnsupportedPlatform {
                    guidance: "Start the application manually, then select its window.".into(),
                })
            })?;
        gate::app(&app)?;
        Ok(app)
    }
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
pub(crate) mod desktop {
    use crate::{AxNode, Rect};
    use anyhow::{Result, ensure};
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct Control {
        role: String,
        bounds: Rect,
        #[serde(default)]
        title: String,
        #[serde(default)]
        identifier: String,
        #[serde(default)]
        focused: bool,
        #[serde(default)]
        disabled: bool,
        #[serde(default)]
        secure: bool,
    }
    pub(crate) fn parse_controls(data: &[u8]) -> Result<Vec<AxNode>> {
        let rows: Vec<Control> = serde_json::from_slice(data)?;
        ensure!(
            rows.len() < crate::ax_tree::LIMIT,
            "too many desktop controls"
        );
        Ok(rows
            .into_iter()
            .map(|row| AxNode {
                parent: Some(0),
                role: row.role,
                bounds: row.bounds,
                title: if row.secure {
                    String::new()
                } else {
                    row.title.chars().take(2048).collect()
                },
                identifier: row.identifier,
                focused: row.focused,
                disabled: row.disabled,
                secure: row.secure,
                ..Default::default()
            })
            .collect())
    }
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    pub(crate) mod live {
        use crate::{
            AxNode, AxTree, Block, ComputerGate, DesktopAppInfo, WindowSummary, ax_tree::Frame,
            gate, native,
        };
        use anyhow::{Context, Result, bail, ensure};
        use std::{
            hash::{DefaultHasher, Hash, Hasher},
            io::Read,
            process::{Command, Stdio},
            sync::mpsc,
            thread,
            time::{Duration, Instant},
        };
        pub fn unavailable(guidance: &str) -> anyhow::Error {
            Block(ComputerGate::UnsupportedPlatform {
                guidance: guidance.into(),
            })
            .into()
        }
        pub fn app(pid: u32, name: String, path: &str) -> DesktopAppInfo {
            let mut hash = DefaultHasher::new();
            path.hash(&mut hash);
            let bundle_id = format!("{}.{:016x}", std::env::consts::OS, hash.finish());
            DesktopAppInfo {
                pid,
                name,
                bundle_id,
                ..Default::default()
            }
        }
        fn check_app(app: &DesktopAppInfo) -> Result<()> {
            gate::app(app)?;
            // Extend the common terminal/security denylist with executable
            // names that don't contain "terminal" on these desktops.
            if matches!(
                app.name.to_ascii_lowercase().as_str(),
                "xterm"
                    | "konsole"
                    | "alacritty"
                    | "kitty"
                    | "wezterm-gui"
                    | "foot"
                    | "urxvt"
                    | "cmd"
                    | "conhost"
                    | "powershell"
                    | "pwsh"
                    | "credentialuibroker"
                    | "consent"
                    | "logonui"
            ) {
                return Err(gate::deny("protected application or security surface"));
            }
            Ok(())
        }
        pub fn protect(mut apps: Vec<DesktopAppInfo>) -> Vec<DesktopAppInfo> {
            for app in &mut apps {
                if check_app(app).is_err() {
                    for w in &mut app.windows {
                        w.title.clear();
                    }
                }
            }
            apps
        }
        pub fn identify(pid: u32) -> Result<DesktopAppInfo> {
            gate::pid(pid)?;
            let app = native::list_apps()?
                .into_iter()
                .find(|app| app.pid == pid)
                .context("no GUI application for PID")?;
            check_app(&app)?;
            Ok(app)
        }
        pub fn owned(app: &DesktopAppInfo, id: u32) -> Result<WindowSummary> {
            let win = app
                .windows
                .iter()
                .find(|w| w.window_id == id && id != 0 && w.onscreen)
                .context("no visible window with this owner")?;
            gate::window_title(&win.title)?;
            Ok(win.clone())
        }
        pub fn window(pid: u32, id: u32) -> Result<WindowSummary> {
            owned(&identify(pid)?, id)
        }
        pub fn frame(
            app: DesktopAppInfo,
            window: WindowSummary,
            mut controls: Vec<AxNode>,
        ) -> Frame {
            controls.insert(
                0,
                AxNode {
                    role: "AXWindow".into(),
                    title: window.title.clone(),
                    bounds: window.bounds,
                    ..Default::default()
                },
            );
            Frame {
                tree: AxTree::new(app, window, controls),
            }
        }
        pub fn revalidate(tree: &AxTree) -> Result<()> {
            let app = identify(tree.app.pid)?;
            ensure!(
                app.bundle_id == tree.app.bundle_id
                    && app.name == tree.app.name
                    && owned(&app, tree.window.window_id)? == tree.window,
                "application or window changed"
            );
            Ok(())
        }
        // Drain the pipe concurrently so a large PNG cannot deadlock the child.
        pub fn run(cmd: &mut Command) -> Result<Vec<u8>> {
            const MAX: usize = 32 << 20;
            let mut child = cmd
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()?;
            let pipe = child.stdout.take().context("missing helper output")?;
            let (tx, rx) = mpsc::sync_channel(1);
            thread::spawn(move || {
                let mut bytes = Vec::new();
                let read = pipe.take(MAX as u64 + 1).read_to_end(&mut bytes);
                let _ = tx.send(read.map(|_| bytes));
            });
            let start = Instant::now();
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        ensure!(status.success(), "desktop helper failed");
                        break;
                    }
                    Ok(None) if start.elapsed() < Duration::from_secs(10) => {
                        thread::sleep(Duration::from_millis(10))
                    }
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        bail!("desktop helper timed out")
                    }
                }
            }
            let bytes = rx
                .recv_timeout(Duration::from_secs(1))
                .context("desktop helper output timed out")??;
            ensure!(bytes.len() <= MAX, "desktop output too large");
            Ok(bytes)
        }
    }
}
