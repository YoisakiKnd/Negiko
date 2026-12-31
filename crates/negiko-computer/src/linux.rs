#![forbid(unsafe_code)]
//! X11/XWayland window IDs and optional AT-SPI. Never activate a window or send untargeted keys.
use crate::{Rect, WindowSummary};

pub(crate) fn parse_wmctrl_windows(raw: &str) -> Vec<(u32, WindowSummary)> {
    raw.lines()
        .filter_map(|line| {
            let mut cols = line.split_whitespace();
            let id = u32::from_str_radix(cols.next()?.strip_prefix("0x")?, 16).ok()?;
            let _desktop = cols.next()?.parse::<i32>().ok()?;
            let pid = cols.next()?.parse().ok()?;
            let bounds = Rect {
                x: cols.next()?.parse().ok()?,
                y: cols.next()?.parse().ok()?,
                w: cols.next()?.parse().ok()?,
                h: cols.next()?.parse().ok()?,
            };
            let _host = cols.next()?;
            if id == 0 || pid <= 1 || bounds.w == 0 || bounds.h == 0 {
                return None;
            }
            Some((
                pid,
                WindowSummary {
                    window_id: id,
                    title: cols.collect::<Vec<_>>().join(" "),
                    bounds,
                    onscreen: true,
                },
            ))
        })
        .collect()
}

#[cfg(target_os = "linux")]
pub(super) use live::*;
#[cfg(target_os = "linux")]
mod live {
    use super::*;
    pub(crate) use crate::apps::desktop::live::{identify, window};
    use crate::{
        AxNode, Block, ComputerDoctorReport, ComputerGate, ComputerStep as Step, DesktopAppInfo,
        actions,
        apps::desktop::{live::*, parse_controls},
        ax_tree::{self, Frame},
    };
    use anyhow::{Context, Result, bail, ensure};
    use std::{
        collections::BTreeMap, env, fs, os::unix::fs::PermissionsExt, process::Command,
        time::Duration,
    };
    const SETUP: &str = "Use an X11 or XWayland session with DISPLAY, wmctrl and xdotool. Enable AT-SPI2 and install gdbus and python3-pyatspi for controls.";
    fn has(name: &str) -> bool {
        env::split_paths(&env::var_os("PATH").unwrap_or_default()).any(|dir| {
            dir.is_absolute()
                && dir
                    .join(name)
                    .metadata()
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
    }
    fn display(var: &str) -> bool {
        env::var_os(var).is_some_and(|v| !v.is_empty())
    }
    fn bus() -> bool {
        has("gdbus")
            && run(Command::new("gdbus").args([
                "call",
                "--session",
                "--timeout",
                "2",
                "--dest",
                "org.a11y.Bus",
                "--object-path",
                "/org/a11y/bus",
                "--method",
                "org.a11y.Bus.GetAddress",
            ]))
            .is_ok_and(|bytes| String::from_utf8_lossy(&bytes).contains("unix:"))
    }
    pub fn doctor() -> ComputerDoctorReport {
        let windows =
            display("DISPLAY") && has("wmctrl") && run(Command::new("wmctrl").arg("-m")).is_ok();
        let input = windows && has("xdotool");
        let ax_trusted = input
            && bus()
            && run(Command::new("python3").args(["-I", "-c", "import pyatspi"])).is_ok();
        let window_capture_ready =
            windows && (has("import") || (display("WAYLAND_DISPLAY") && has("grim") && input));
        let mut guidance = String::new();
        if !ax_trusted {
            guidance.push_str(SETUP);
        }
        if !window_capture_ready {
            if has("gnome-screenshot") {
                guidance.push_str(" gnome-screenshot cannot pin a window ID.");
            }
            guidance.push_str(
                " Install ImageMagick (import) or grim on Wayland with XWayland window metadata.",
            );
        }
        ComputerDoctorReport {
            platform: "linux".into(),
            ax_trusted,
            window_capture_ready,
            guidance,
        }
    }
    fn windows() -> Result<Vec<(u32, WindowSummary)>> {
        if !display("DISPLAY") {
            return Err(unavailable(SETUP));
        }
        let bytes = run(Command::new("wmctrl").arg("-lpG")).map_err(|_| unavailable(SETUP))?;
        Ok(parse_wmctrl_windows(&String::from_utf8_lossy(&bytes)))
    }
    pub fn list_apps() -> Result<Vec<DesktopAppInfo>> {
        let mut apps = BTreeMap::new();
        for (pid, win) in windows()? {
            let Ok(exe) = fs::read_link(format!("/proc/{pid}/exe")) else {
                continue;
            };
            let Some(name) = exe.file_name().and_then(|v| v.to_str()) else {
                continue;
            };
            apps.entry(pid)
                .or_insert_with(|| app(pid, name.into(), &exe.to_string_lossy()))
                .windows
                .push(win);
        }
        Ok(protect(apps.into_values().collect()))
    }
    // Read labels and geometry, never editable values. Ambiguous matches use
    // the window-only frame rather than attaching a sibling's controls.
    const TREE: &str = r#"
import json,sys,pyatspi as ax
pid,title=int(sys.argv[1]),sys.argv[2]
roles={'push button':'AXButton','text':'AXTextField','entry':'AXTextField','password text':'AXTextField','label':'AXStaticText','check box':'AXCheckBox','link':'AXLink','menu item':'AXMenuItem'}
rows=[]
def walk(n,depth):
    if depth>32 or len(rows)>=1499: return
    role=n.getRoleName()
    secure=role=='password text'
    if role in roles:
        s=n.getState()
        if s.contains(ax.STATE_SHOWING):
            x,y,w,h=n.queryComponent().getExtents(ax.DESKTOP_COORDS)
            rows.append(dict(role=roles[role],title='' if secure else n.name,secure=secure,focused=s.contains(ax.STATE_FOCUSED),disabled=not s.contains(ax.STATE_ENABLED),bounds=dict(x=x,y=y,w=w,h=h)))
    if not secure:
        for child in n: walk(child,depth+1)
wins=[w for a in ax.Registry.getDesktop(0) if a.get_process_id()==pid for w in a if w.name==title]
if len(wins)==1: walk(wins[0],0)
print(json.dumps(rows))
"#;
    pub fn read(pid: u32, id: u32) -> Result<Frame> {
        let app = identify(pid)?;
        let win = owned(&app, id)?;
        let mut controls = if bus() {
            run(Command::new("python3").args(["-I", "-c", TREE, &pid.to_string(), &win.title]))
                .and_then(|bytes| parse_controls(&bytes))
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        if controls.is_empty() {
            controls.push(AxNode {
                role: "AXCanvas".into(),
                parent: Some(0),
                title: win.title.clone(),
                bounds: win.bounds,
                ..Default::default()
            });
        }
        Ok(frame(app, win, controls))
    }
    fn xdo(action: &str, id: &str, args: &[&str]) -> Result<()> {
        run(Command::new("xdotool")
            .args([action, "--window", id])
            .args(args))
        .map(|_| ())
    }
    fn key(chord: &str) -> Result<String> {
        actions::parse_key(chord)?;
        let lower = chord.to_ascii_lowercase();
        Ok(lower
            .split('+')
            .map(|key| match key {
                "cmd" | "command" | "control" => "ctrl",
                "option" => "alt",
                "enter" | "return" => "Return",
                "escape" | "esc" => "Escape",
                "tab" => "Tab",
                "backspace" => "BackSpace",
                "delete" => "Delete",
                "left" => "Left",
                "right" => "Right",
                "up" => "Up",
                "down" => "Down",
                "home" => "Home",
                "end" => "End",
                "pageup" => "Prior",
                "pagedown" => "Next",
                "-" => "minus",
                "=" => "equal",
                "[" => "bracketleft",
                "]" => "bracketright",
                s => s,
            })
            .collect::<Vec<_>>()
            .join("+"))
    }
    pub fn perform(frame: &Frame, index: Option<usize>, step: &Step) -> Result<()> {
        let tree = &frame.tree;
        if let Step::Wait { delay_ms } = step {
            std::thread::sleep(Duration::from_millis(*delay_ms));
            return Ok(());
        }
        if !has("xdotool") {
            return Err(unavailable(SETUP));
        }
        revalidate(tree)?;
        let id = tree.window.window_id.to_string();
        match step {
            Step::Click {
                double, secondary, ..
            } => {
                let node = &tree.nodes[index.context("missing click target")?];
                let win = tree.window.bounds;
                let r = ax_tree::intersect(win, node.bounds).context("off-window control")?;
                let x = r.x.abs_diff(win.x) + r.w / 2;
                let y = r.y.abs_diff(win.y) + r.h / 2;
                xdo("mousemove", &id, &[&x.to_string(), &y.to_string()])?;
                xdo(
                    "click",
                    &id,
                    &[
                        "--repeat",
                        if *double { "2" } else { "1" },
                        if *secondary { "3" } else { "1" },
                    ],
                )
            }
            Step::PressKey { key_chord } => xdo("key", &id, &[&key(key_chord)?]),
            Step::Fill { value, append, .. } => {
                let target = &tree.nodes[index.context("missing text target")?];
                ensure!(
                    target.focused && !target.secure,
                    "focus the writable control before typing"
                );
                if !append {
                    xdo("key", &id, &["ctrl+a"])?;
                }
                xdo("type", &id, &["--", value])
            }
            _ => bail!("unsupported X11 action"),
        }
    }
    fn unobscured(tree: &crate::AxTree) -> Result<()> {
        let current = run(Command::new("xdotool").arg("getactivewindow"))?;
        ensure!(
            std::str::from_utf8(&current)?.trim().parse::<u32>()? == tree.window.window_id
                && windows()?
                    .iter()
                    .all(|(_, w)| w.window_id == tree.window.window_id
                        || ax_tree::intersect(w.bounds, tree.window.bounds).is_none()),
            "grim requires an active, unobscured window"
        );
        Ok(())
    }
    pub fn capture(frame: &Frame, roi: Rect) -> Result<Vec<u8>> {
        let tree = &frame.tree;
        let win = &tree.window;
        ensure!(ax_tree::area(win.bounds) <= 16_000_000, "capture too large");
        revalidate(tree)?;
        let bytes = if has("import") {
            let crop = format!("{}x{}+{}+{}", roi.w, roi.h, roi.x, roi.y);
            run(Command::new("import").args([
                "-window",
                &format!("0x{:x}", win.window_id),
                "-crop",
                &crop,
                "png:-",
            ]))?
        } else if display("WAYLAND_DISPLAY") && has("grim") && has("xdotool") {
            unobscured(tree)?;
            let geometry = format!(
                "{},{} {}x{}",
                win.bounds.x.saturating_add(roi.x),
                win.bounds.y.saturating_add(roi.y),
                roi.w,
                roi.h
            );
            let data = run(Command::new("grim").args(["-g", &geometry, "-"]))?;
            unobscured(tree)?;
            data
        } else {
            return Err(Block(ComputerGate::WindowCaptureRequired {
                guidance: doctor().guidance,
            })
            .into());
        };
        revalidate(tree)?;
        ensure!(
            bytes.starts_with(b"\x89PNG") && bytes.len() <= 2 << 20,
            "invalid or oversized window PNG"
        );
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wmctrl_keeps_negative_coordinates_and_titles() {
        let windows = parse_wmctrl_windows(
            "0x03af0010  1  4242  -1600  17  1440  800  host  Editor — two words\ninvalid\n0x1 0 0 2 2 30 10 host denied\n0x12 -1 345 0 0 34 78 host",
        );
        assert_eq!(windows.len(), 2);
        let (pid, win) = &windows[0];
        assert_eq!(
            (*pid, win.window_id, win.bounds.x),
            (4242, 0x03af0010, -1600)
        );
        assert_eq!(win.title, "Editor — two words");
        assert!(windows[1].1.title.is_empty());
    }
    #[test]
    fn atspi_password_is_protected() {
        let nodes=crate::apps::desktop::parse_controls(br#"[{"role":"AXTextField","title":"ignored","focused":true,"secure":true,"bounds":{"x":1,"y":2,"w":100,"h":30}}]"#).unwrap();
        assert!(nodes[0].title.is_empty() && nodes[0].focused && nodes[0].secure);
    }
}
