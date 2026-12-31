//! Only native boundary. All Create/Copy returns are wrapped under the create
//! rule; borrowed collection members are retained before their container drops.
use super::{
    AxNode, AxTree, ComputerDoctorReport, ComputerGate, ComputerStep, DesktopAppInfo, Rect,
    WindowSummary,
    ax_tree::{Frame, near},
    gate::{self, Block},
};
use anyhow::{Context, Result, bail, ensure};
use core_foundation::{
    array::{CFArray, CFArrayRef},
    base::{CFType, CFTypeRef, TCFType},
    boolean::CFBoolean,
    dictionary::{CFDictionary, CFDictionaryGetValue},
    number::CFNumber,
    string::CFString,
};
use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication, NSWorkspace};
use std::{
    process::{Command, Stdio},
    ptr,
    time::{Duration, Instant},
};
mod ax;
mod input;
pub(super) use ax::{Handles, read};
pub(super) use input::perform;

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> u8;
}
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGWindowListCopyWindowInfo(option: u32, relative: u32) -> CFArrayRef;
}
pub(super) fn doctor() -> ComputerDoctorReport {
    // SAFETY: both are parameterless preflights, not consent requests.
    let (ax, capture) = unsafe { (AXIsProcessTrusted() != 0, CGPreflightScreenCaptureAccess()) };
    let mut tips = Vec::new();
    if !ax {
        tips.push("Enable Accessibility for the host in System Settings > Privacy & Security, then restart the host.")
    }
    if !capture {
        tips.push("For window screenshots only, grant Screen Recording to the host and restart it.")
    }
    ComputerDoctorReport {
        platform: "macos".into(),
        ax_trusted: ax,
        window_capture_ready: capture,
        guidance: tips.join(" "),
    }
}
fn text(v: &CFType) -> Option<String> {
    v.downcast::<CFString>()
        .map(|s| s.to_string().chars().take(2048).collect())
}
fn number(v: &CFType) -> Option<f64> {
    v.downcast::<CFNumber>()?.to_f64().filter(|n| n.is_finite())
}
fn boolean(v: &CFType) -> Option<bool> {
    v.downcast::<CFBoolean>()
        .map(bool::from)
        .or_else(|| number(v).map(|n| n != 0.))
}
fn member(dict: &CFDictionary, name: &str) -> Option<CFType> {
    let key = CFString::new(name);
    // SAFETY: CGWindowList dictionaries have CFString keys and CFType values.
    unsafe {
        let p = CFDictionaryGetValue(dict.as_concrete_TypeRef(), key.as_CFTypeRef());
        (!p.is_null()).then(|| CFType::wrap_under_get_rule(p))
    }
}
fn at(array: &CFArray, i: usize) -> Option<CFType> {
    let raw = *array.get(i as isize)?;
    // SAFETY: the AX and CG arrays used here only hold CF objects.
    (!raw.is_null()).then(|| unsafe { CFType::wrap_under_get_rule(raw) })
}
fn entry(dict: &CFDictionary) -> Option<(u32, WindowSummary)> {
    let int = |name| number(&member(dict, name)?);
    if int("kCGWindowLayer")? != 0. || int("kCGWindowAlpha")? <= 0. {
        return None;
    }
    let pid = int("kCGWindowOwnerPID")? as u32;
    let window_id = int("kCGWindowNumber")? as u32;
    let b = member(dict, "kCGWindowBounds")?.downcast::<CFDictionary>()?;
    let point = |name| number(&member(&b, name)?);
    let bounds = Rect {
        x: point("X")?.round() as i32,
        y: point("Y")?.round() as i32,
        w: point("Width")?.round() as u32,
        h: point("Height")?.round() as u32,
    };
    if window_id == 0 || bounds.w == 0 || bounds.h == 0 {
        return None;
    }
    let onscreen = member(dict, "kCGWindowIsOnscreen")
        .and_then(|v| boolean(&v))
        .unwrap_or(false);
    let title = member(dict, "kCGWindowName")
        .and_then(|v| text(&v))
        .unwrap_or_default();
    Some((
        pid,
        WindowSummary {
            window_id,
            title,
            bounds,
            onscreen,
        },
    ))
}
fn windows() -> Result<Vec<(u32, WindowSummary)>> {
    // SAFETY: exclude desktop elements; this reads metadata, not pixels.
    let array = unsafe {
        let raw = CGWindowListCopyWindowInfo(16, 0);
        ensure!(!raw.is_null(), "window server unavailable");
        CFArray::wrap_under_create_rule(raw)
    };
    Ok((0..array.len().min(8192) as usize)
        .filter_map(|i| entry(&at(&array, i)?.downcast::<CFDictionary>()?))
        .collect())
}
fn info(app: &NSRunningApplication) -> Option<DesktopAppInfo> {
    let pid = u32::try_from(app.processIdentifier()).ok()?;
    if pid == 0 || app.isTerminated() {
        return None;
    }
    Some(DesktopAppInfo {
        pid,
        bundle_id: app.bundleIdentifier()?.to_string(),
        name: app.localizedName()?.to_string(),
        frontmost: app.isActive(),
        windows: vec![],
    })
}
pub(super) fn list_apps() -> Result<Vec<DesktopAppInfo>> {
    let mut windows = windows()?;
    objc2::rc::autoreleasepool(|_| {
        let running = NSWorkspace::sharedWorkspace().runningApplications();
        let mut result = Vec::new();
        for i in 0..running.count().min(1024) {
            let app = running.objectAtIndex(i);
            let Some(mut record) = info(&app) else {
                continue;
            };
            let protected = gate::app(&record).is_err();
            windows.retain_mut(|(pid, w)| {
                if *pid != record.pid {
                    return true;
                }
                if protected {
                    w.title.clear()
                }
                record.windows.push(std::mem::take(w));
                false
            });
            if !record.windows.is_empty()
                || app.activationPolicy() == NSApplicationActivationPolicy::Regular
            {
                result.push(record)
            }
        }
        result.sort_by_key(|a| a.pid);
        Ok(result)
    })
}
pub(super) fn identify(pid: u32) -> Result<DesktopAppInfo> {
    gate::pid(pid)?;
    let app = objc2::rc::autoreleasepool(|_| {
        NSRunningApplication::runningApplicationWithProcessIdentifier(pid as i32)
            .and_then(|a| info(&a))
    })
    .context("no running GUI app for PID")?;
    gate::app(&app)?;
    Ok(app)
}
pub(super) fn window(pid: u32, id: u32) -> Result<WindowSummary> {
    let (_, win) = windows()?
        .into_iter()
        .find(|(owner, w)| *owner == pid && w.window_id == id && w.onscreen)
        .context("no visible window with this owner")?;
    gate::window_title(&win.title)?;
    Ok(win)
}
fn revalidate(tree: &AxTree) -> Result<()> {
    let app = identify(tree.app.pid)?;
    ensure!(
        app.bundle_id == tree.app.bundle_id && app.name == tree.app.name,
        "application changed"
    );
    let current = window(tree.app.pid, tree.window.window_id)?;
    ensure!(current.bounds == tree.window.bounds, "window changed");
    Ok(())
}
fn run(cmd: &mut Command) -> Result<()> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                ensure!(status.success(), "system helper failed: {status}");
                return Ok(());
            }
            Ok(None) if start.elapsed() < Duration::from_secs(5) => {
                std::thread::sleep(Duration::from_millis(20))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                bail!("system helper timed out")
            }
        }
    }
}
pub(super) fn launch(bundle: &str) -> Result<DesktopAppInfo> {
    let lookup = || -> Result<Option<DesktopAppInfo>> {
        let app = list_apps()?
            .into_iter()
            .find(|a| a.bundle_id.eq_ignore_ascii_case(bundle));
        if let Some(a) = &app {
            gate::app(a)?
        }
        Ok(app)
    };
    if let Some(app) = lookup()? {
        return Ok(app);
    }
    run(Command::new("/usr/bin/open").args(["-g", "-j", "-b", bundle]))?;
    for _ in 0..30 {
        if let Some(app) = lookup()? {
            return Ok(app);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    bail!("background app not found after launch")
}
pub(super) fn capture(frame: &Frame, roi: Rect) -> Result<Vec<u8>> {
    use std::io::Read;
    use std::os::unix::fs::PermissionsExt;
    let report = doctor();
    if !report.window_capture_ready {
        return Err(Block(ComputerGate::WindowCaptureRequired {
            guidance: report.guidance,
        })
        .into());
    }
    let tree = &frame.tree;
    let id = tree.window.window_id;
    ensure!(
        id > 0 && crate::ax_tree::area(tree.window.bounds) <= 16_000_000,
        "invalid capture window"
    );
    let dir = tempfile::Builder::new()
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir()?;
    let file = dir.path().join("window.png");
    revalidate(tree)?;
    // Always pass one explicit nonzero window ID. No desktop/screen fallback.
    run(Command::new("/usr/sbin/screencapture")
        .args(["-x", "-o", "-t", "png", "-l", &id.to_string()])
        .arg(&file))?;
    revalidate(tree)?;
    let mut data = Vec::new();
    std::fs::File::open(file)?
        .take((32 << 20) + 1)
        .read_to_end(&mut data)?;
    ensure!(data.len() <= 32 << 20, "capture too large");
    crate::capture::crop(&data, tree.window.bounds, roi)
}
