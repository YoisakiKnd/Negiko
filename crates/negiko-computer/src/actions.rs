use crate::{
    ComputerStep as Step, Rect,
    ax_tree::{intersect, near},
    collapse::Snapshot,
};
use anyhow::{Context, Result, bail, ensure};

pub(crate) struct Key {
    pub code: u16,
    pub command: bool,
    #[cfg(target_os = "macos")]
    pub flags: u64,
}
pub(crate) fn parse_key(chord: &str) -> Result<Key> {
    ensure!(chord.len() <= 64, "key chord too long");
    let lower = chord.to_ascii_lowercase();
    let mut parts = lower.split('+');
    let key = parts.next_back().context("missing key")?;
    let mut flags = 0u64;
    for part in parts {
        let bit = match part {
            "cmd" | "command" => 1 << 20,
            "alt" | "option" => 1 << 19,
            "ctrl" | "control" => 1 << 18,
            "shift" => 1 << 17,
            _ => bail!("unsupported modifier"),
        };
        ensure!(flags & bit == 0, "duplicate key modifier");
        flags |= bit;
    }
    let code = match key {
        "enter" | "return" => 36,
        "escape" | "esc" => 53,
        "tab" => 48,
        "space" => 49,
        "backspace" => 51,
        "delete" => 117,
        "left" => 123,
        "right" => 124,
        "down" => 125,
        "up" => 126,
        "home" => 115,
        "end" => 119,
        "pageup" => 116,
        "pagedown" => 121,
        _ => [
            "a", "s", "d", "f", "h", "g", "z", "x", "c", "v", "§", "b", "q", "w", "e", "r", "y",
            "t", "1", "2", "3", "4", "6", "5", "=", "9", "7", "-", "8", "0", "]", "o", "u", "[",
            "i", "p",
        ]
        .iter()
        .position(|s| *s == key)
        .context("unsupported key")? as u16,
    };
    let command = flags & (1 << 20) != 0;
    ensure!(
        !(command && matches!(code, 4 | 46 | 48 | 49 | 53))
            && !(flags & (1 << 18) != 0 && matches!(code, 3 | 18..=29 | 123..=126)),
        "app or space switching shortcuts are blocked"
    );
    Ok(Key {
        code,
        command,
        #[cfg(target_os = "macos")]
        flags,
    })
}
fn target(step: &Step) -> Option<&str> {
    match step {
        Step::Click { target_ref, .. }
        | Step::Fill { target_ref, .. }
        | Step::SetValue { target_ref, .. }
        | Step::Scroll {
            target_ref: Some(target_ref),
            ..
        } => Some(target_ref),
        _ => None,
    }
}
pub(crate) fn resolve(old: &Snapshot, live: &Snapshot, id: &str) -> Result<usize> {
    let prior = old
        .controls
        .iter()
        .find(|c| c.id == id)
        .context("unknown or stale ref")?;
    let i = live
        .controls
        .iter()
        .position(|c| c.id == id)
        .context("control disappeared")?;
    let node = &live.controls[i];
    ensure!(
        prior.role == node.role
            && prior.identifier == node.identifier
            && prior.label == node.label
            && prior.action_label == node.action_label
            && near(prior.bounds, node.bounds)
            && near(old.bounds, live.bounds),
        "stale control: refresh window snapshot"
    );
    Ok(i)
}
pub(crate) fn validate(step: &Step, old: &Snapshot, live: &Snapshot) -> Result<Option<usize>> {
    let index = target(step).map(|id| resolve(old, live, id)).transpose()?;
    let role = index.map_or("", |i| live.controls[i].role.as_str());
    match step {
        Step::Wait { delay_ms } => ensure!(*delay_ms <= 5000, "wait exceeds five seconds"),
        Step::Fill { value, .. } => ensure!(
            value.len() <= 16 * 1024
                && !value.contains('\0')
                && matches!(
                    role,
                    "AXTextField" | "AXTextArea" | "AXSearchField" | "AXComboBox"
                ),
            "not a writable text control or invalid text"
        ),
        Step::SetValue { numeric_value, .. } => ensure!(
            numeric_value.is_finite() && matches!(role, "AXSlider" | "AXStepper" | "AXIncrementor"),
            "not a numeric control"
        ),
        Step::Scroll {
            delta_x, delta_y, ..
        } => ensure!(
            delta_x.unsigned_abs() <= 10000 && delta_y.unsigned_abs() <= 10000,
            "excessive scroll"
        ),
        Step::Click {
            double: true,
            secondary: true,
            ..
        } => bail!("secondary double-click unsupported"),
        _ => (),
    }
    Ok(index)
}
pub(crate) fn region(
    old: &Snapshot,
    live: &Snapshot,
    id: Option<&str>,
    roi: Option<Rect>,
) -> Result<Rect> {
    ensure!(id.is_none() || roi.is_none(), "choose target_ref or roi");
    let window = live.bounds;
    let local = Rect {
        x: 0,
        y: 0,
        w: window.w,
        h: window.h,
    };
    if let Some(id) = id {
        let region = live.controls[resolve(old, live, id)?].bounds;
        let r = intersect(region, window).context("ref outside window")?;
        return Ok(Rect {
            x: r.x.checked_sub(window.x).context("invalid x")?,
            y: r.y.checked_sub(window.y).context("invalid y")?,
            ..r
        });
    }
    let r = roi.unwrap_or(local);
    ensure!(intersect(r, local) == Some(r), "ROI outside window");
    Ok(r)
}
