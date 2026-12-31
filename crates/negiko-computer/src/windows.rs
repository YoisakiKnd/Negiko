#![forbid(unsafe_code)]
//! Windows PowerShell adapter. Scripts are static; dynamic values are data in the child's environment.
use crate::{Rect, WindowSummary};
use anyhow::Result;
use serde::Deserialize;

#[derive(Deserialize)]
struct Row {
    pid: u32,
    name: String,
    path: String,
    handle: u32,
    title: String,
    bounds: Rect,
    visible: bool,
}
pub(crate) fn parse_process_windows(
    bytes: &[u8],
) -> Result<Vec<(u32, String, String, WindowSummary)>> {
    let rows: Vec<Row> =
        serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes))?;
    Ok(rows
        .into_iter()
        .filter(|r| {
            r.pid > 1
                && r.handle != 0
                && !r.name.is_empty()
                && !r.path.is_empty()
                && r.bounds.w > 0
                && r.bounds.h > 0
        })
        .map(|r| {
            (
                r.pid,
                r.name,
                r.path,
                WindowSummary {
                    window_id: r.handle,
                    title: r.title,
                    bounds: r.bounds,
                    onscreen: r.visible,
                },
            )
        })
        .collect())
}

#[cfg(target_os = "windows")]
pub(super) use live::*;
#[cfg(target_os = "windows")]
mod live {
    use super::*;
    pub(crate) use crate::apps::desktop::live::{identify, window};
    use crate::{
        Block, ComputerDoctorReport, ComputerGate, ComputerStep as Step, DesktopAppInfo, actions,
        apps::desktop::{live::*, parse_controls},
        ax_tree::{self, Frame},
    };
    use anyhow::{Context, bail, ensure};
    use std::{process::Command, time::Duration};
    const SETUP: &str = "Use an interactive Windows desktop with Windows PowerShell 5.1 and .NET UIAutomation. Run at the same integrity level as the target.";
    const INIT: &str = r#"
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
if (![Environment]::UserInteractive -or !(Get-Process -Id $PID).SessionId) {throw 'No desktop'}
function Bounds($r) { @{x=[int]$r.X;y=[int]$r.Y;w=[int]$r.Width;h=[int]$r.Height} }
"#;
    const LIST: &str = r#"
$rows=@(Get-Process | Where-Object MainWindowHandle -ne 0 | ForEach-Object {
    try {
        $w=[System.Windows.Automation.AutomationElement]::FromHandle($_.MainWindowHandle).Current
        if ($w.ProcessId -eq $_.Id -and $_.Path) {
            @{pid=$_.Id;name=$_.ProcessName;path=$_.Path;handle=$_.MainWindowHandle.ToInt64();title=$_.MainWindowTitle;bounds=(Bounds $w.BoundingRectangle);visible=(!$w.IsOffscreen)}
        }
    } catch { }
})
ConvertTo-Json -Compress -Depth 5 -InputObject $rows
"#;
    const TARGET: &str = r#"
$h=[IntPtr]([long]$env:N_WINDOW)
$p=Get-Process -Id ([int]$env:N_PID)
$root=[System.Windows.Automation.AutomationElement]::FromHandle($h)
if ($p.MainWindowHandle -ne $h -or $root.Current.ProcessId -ne $p.Id -or $root.Current.IsOffscreen) {throw 'Target changed'}
"#;
    const CONTROLS: &str = r#"
$roles=@{Button='AXButton';Text='AXStaticText';Edit='AXTextField';CheckBox='AXCheckBox';Hyperlink='AXLink';MenuItem='AXMenuItem';ComboBox='AXComboBox';RadioButton='AXRadioButton'}
$items=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
$rows=@(foreach ($item in $items) {
    $v=$item.Current
    $role=$roles[$v.ControlType.ProgrammaticName.Split('.')[-1]]
    if (!$role -or $v.IsOffscreen -or $v.ProcessId -ne $p.Id) {continue}
    $identifier=($item.GetRuntimeId() -join '.')
    $title=if ($v.IsPassword) {''} else {$v.Name}
    if ($env:N_OPERATION -ne 'read') {
        if ($identifier -ne $env:N_CONTROL) {continue}
        if (!$v.IsEnabled -or $v.IsPassword -or $title -cne $env:N_TITLE) {throw 'Control changed'}
        if ($env:N_OPERATION -eq 'invoke') {
            $item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        } elseif ($env:N_OPERATION -eq 'fill') {
            $pattern=$item.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $value=$env:N_VALUE
            if ($env:N_APPEND -eq 'true') {$value=$pattern.Current.Value+$value}
            $pattern.SetValue([string]$value)
        } else {throw 'Unknown action'}
        exit 0
    }
    @{role=$role;title=$title;identifier=$identifier;bounds=(Bounds $v.BoundingRectangle);secure=$v.IsPassword;focused=$v.HasKeyboardFocus;disabled=(!$v.IsEnabled)}
})
if ($env:N_OPERATION -ne 'read') {throw 'Missing control'}
ConvertTo-Json -Compress -Depth 5 -InputObject $rows
"#;
    // Target a specific HWND. No global SendKeys, activation or CopyFromScreen fallback.
    const WIN32: &str = r#"
Add-Type -Namespace Negiko -Name Window -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PrintWindow(System.IntPtr h, System.IntPtr dc, uint flags);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h, uint op, System.IntPtr w, System.IntPtr l);
'@
"#;
    const KEY: &str = r#"
$key=[IntPtr]([int]$env:N_KEY)
if (![Negiko.Window]::PostMessage($h,256,$key,[IntPtr]::Zero)) {throw 'Key down failed'}
if (![Negiko.Window]::PostMessage($h,257,$key,[IntPtr]::Zero)) {throw 'Key up failed'}
"#;
    const CAPTURE: &str = r#"
Add-Type -AssemblyName System.Drawing
$r=$root.Current.BoundingRectangle
if ([int]$r.Width -ne [int]$env:N_WIDTH -or [int]$r.Height -ne [int]$env:N_HEIGHT) {throw 'Geometry changed'}
$bmp=[System.Drawing.Bitmap]::new([int]$r.Width,[int]$r.Height)
$g=[System.Drawing.Graphics]::FromImage($bmp)
$dc=$g.GetHdc()
try {if (![Negiko.Window]::PrintWindow($h,$dc,2)) {throw 'Capture denied'}} finally {$g.ReleaseHdc($dc); $g.Dispose()}
$roi=[System.Drawing.Rectangle]::new([int]$env:N_X,[int]$env:N_Y,[int]$env:N_W,[int]$env:N_H)
$part=$bmp.Clone($roi,$bmp.PixelFormat)
$stream=New-Object System.IO.MemoryStream
$part.Save($stream,[System.Drawing.Imaging.ImageFormat]::Png)
[Console]::OpenStandardOutput().Write($stream.ToArray(),0,$stream.Length)
$part.Dispose();$stream.Dispose();$bmp.Dispose()
"#;
    fn ps(script: &str) -> Command {
        let mut cmd = Command::new("powershell.exe");
        cmd.args(["-NoLogo", "-NonInteractive", "-NoProfile", "-Command"])
            .arg(format!("{INIT}\n{script}"));
        cmd
    }
    fn target(pid: u32, id: u32, script: &str) -> Command {
        let mut cmd = ps(&format!("{TARGET}\n{script}"));
        cmd.env("N_PID", pid.to_string())
            .env("N_WINDOW", id.to_string());
        cmd
    }
    pub fn doctor() -> ComputerDoctorReport {
        let probe = "if (![System.Windows.Automation.AutomationElement]::RootElement) {throw 'UIA inaccessible'}";
        let ax_trusted = run(&mut ps(probe)).is_ok();
        let window_capture_ready = ax_trusted
            && run(&mut ps(&format!(
                "{WIN32}\nAdd-Type -AssemblyName System.Drawing"
            )))
            .is_ok();
        ComputerDoctorReport {
            platform: "windows".into(),
            ax_trusted,
            window_capture_ready,
            guidance: if window_capture_ready {
                String::new()
            } else {
                SETUP.into()
            },
        }
    }
    pub fn list_apps() -> Result<Vec<DesktopAppInfo>> {
        let bytes = run(&mut ps(LIST)).map_err(|_| unavailable(SETUP))?;
        let rows = parse_process_windows(&bytes)?;
        Ok(protect(
            rows.into_iter()
                .map(|(pid, name, path, win)| {
                    let mut a = app(pid, name, &path);
                    a.windows.push(win);
                    a
                })
                .collect(),
        ))
    }
    pub fn read(pid: u32, id: u32) -> Result<Frame> {
        let app = identify(pid)?;
        let win = owned(&app, id)?;
        let bytes = run(target(pid, id, CONTROLS).env("N_OPERATION", "read")).map_err(|_| {
            Block(ComputerGate::AxPermissionRequired {
                guidance: SETUP.into(),
            })
        })?;
        Ok(frame(app, win, parse_controls(&bytes)?))
    }
    pub fn perform(frame: &Frame, index: Option<usize>, step: &Step) -> Result<()> {
        let tree = &frame.tree;
        let command = |script: &str| target(tree.app.pid, tree.window.window_id, script);
        revalidate(tree)?;
        match step {
            Step::Wait { delay_ms } => std::thread::sleep(Duration::from_millis(*delay_ms)),
            Step::Click {
                double: false,
                secondary: false,
                ..
            }
            | Step::Fill { .. } => {
                let node = &tree.nodes[index.context("no control")?];
                ensure!(
                    !node.secure && !node.identifier.is_empty(),
                    "protected or missing control"
                );
                let mut cmd = command(CONTROLS);
                cmd.env("N_CONTROL", &node.identifier)
                    .env("N_TITLE", &node.title);
                if let Step::Fill { value, append, .. } = step {
                    cmd.env("N_OPERATION", "fill")
                        .env("N_VALUE", value)
                        .env("N_APPEND", append.to_string());
                } else {
                    cmd.env("N_OPERATION", "invoke");
                }
                run(&mut cmd)?;
            }
            Step::PressKey { key_chord } => {
                actions::parse_key(key_chord)?;
                let upper = key_chord.to_ascii_uppercase();
                let vk = match upper.as_str() {
                    "ENTER" | "RETURN" => 13,
                    "ESCAPE" | "ESC" => 27,
                    "TAB" => 9,
                    "SPACE" => 32,
                    "BACKSPACE" => 8,
                    "DELETE" => 46,
                    "LEFT" => 37,
                    "RIGHT" => 39,
                    "UP" => 38,
                    "DOWN" => 40,
                    s if s.len() == 1 && s.as_bytes()[0].is_ascii_alphanumeric() => s.as_bytes()[0],
                    _ => bail!("unsupported window key"),
                };
                run(command(&format!("{WIN32}\n{KEY}")).env("N_KEY", vk.to_string()))?;
            }
            _ => bail!("unsupported UIAutomation action"),
        }
        Ok(())
    }
    pub fn capture(frame: &Frame, roi: Rect) -> Result<Vec<u8>> {
        let tree = &frame.tree;
        let win = &tree.window;
        ensure!(ax_tree::area(win.bounds) <= 16_000_000, "capture too large");
        revalidate(tree)?;
        let bytes = run(
            target(tree.app.pid, win.window_id, &format!("{WIN32}\n{CAPTURE}"))
                .env("N_WIDTH", win.bounds.w.to_string())
                .env("N_HEIGHT", win.bounds.h.to_string())
                .env("N_X", roi.x.to_string())
                .env("N_Y", roi.y.to_string())
                .env("N_W", roi.w.to_string())
                .env("N_H", roi.h.to_string()),
        )
        .map_err(|_| {
            Block(ComputerGate::WindowCaptureRequired {
                guidance: SETUP.into(),
            })
        })?;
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
    fn powershell_processes_are_bound_to_nonzero_handles() {
        let rows=parse_process_windows(br#"[{"pid":400,"name":"Paint","path":"C:\\Paint.exe","handle":70000,"title":"untitled","bounds":{"x":-20,"y":40,"w":640,"h":480},"visible":true},{"pid":200,"name":"Other","path":"C:\\other.exe","handle":0,"title":"hidden","bounds":{"x":0,"y":0,"w":1,"h":1},"visible":false}]"#).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            (rows[0].0, rows[0].3.window_id, rows[0].3.bounds.x),
            (400, 70000, -20)
        );
        assert!(parse_process_windows(b"[{}]").is_err());
    }
    #[test]
    fn uia_tree_keeps_runtime_ids_and_focus() {
        let nodes=crate::apps::desktop::parse_controls(br#"[{"role":"AXButton","title":"Save","identifier":"42.12","focused":true,"bounds":{"x":1,"y":2,"w":20,"h":10}}]"#).unwrap();
        assert_eq!(nodes[0].identifier, "42.12");
        assert!(nodes[0].focused && !nodes[0].secure);
        assert_eq!(nodes[0].parent, Some(0));
    }
}
