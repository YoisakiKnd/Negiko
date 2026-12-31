//! Input is scoped to an AX element or a PID with a checked, app-local
//! focused window. Never change the frontmost app or move the system cursor.
use super::{ax::Element, *};
use core_foundation::base::CFRange;
use std::ffi::c_void;
#[repr(C)]
#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXUIElementPerformAction(el: CFTypeRef, action: CFTypeRef) -> i32;
    fn AXUIElementIsAttributeSettable(el: CFTypeRef, key: CFTypeRef, result: *mut u8) -> i32;
    fn AXUIElementSetAttributeValue(el: CFTypeRef, key: CFTypeRef, value: CFTypeRef) -> i32;
    fn AXUIElementCopyElementAtPosition(
        el: CFTypeRef,
        x: f32,
        y: f32,
        result: *mut CFTypeRef,
    ) -> i32;
    fn AXValueCreate(kind: u32, value: *const c_void) -> CFTypeRef;
}
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventCreateMouseEvent(
        source: CFTypeRef,
        kind: u32,
        point: Point,
        button: u32,
    ) -> CFTypeRef;
    fn CGEventCreateKeyboardEvent(source: CFTypeRef, key: u16, down: bool) -> CFTypeRef;
    fn CGEventCreateScrollWheelEvent2(
        source: CFTypeRef,
        units: u32,
        wheels: u32,
        dy: i32,
        dx: i32,
        z: i32,
    ) -> CFTypeRef;
    fn CGEventSetLocation(event: CFTypeRef, point: Point);
    fn CGEventSetIntegerValueField(event: CFTypeRef, field: u32, value: i64);
    fn CGEventSetFlags(event: CFTypeRef, flags: u64);
    fn CGEventKeyboardSetUnicodeString(event: CFTypeRef, len: usize, text: *const u16);
    fn CGEventPostToPid(pid: i32, event: CFTypeRef);
}
fn set(el: &Element, key: &str, value: &impl TCFType) -> Result<()> {
    let key = CFString::new(key);
    // SAFETY: retained AX element, CFString and CF value live across the call.
    let rc =
        unsafe { AXUIElementSetAttributeValue(el.raw(), key.as_CFTypeRef(), value.as_CFTypeRef()) };
    ensure!(rc == 0, "AX attribute write failed ({rc})");
    Ok(())
}
fn settable(el: &Element) -> Result<bool> {
    let key = CFString::new("AXValue");
    let mut yes = 0;
    // SAFETY: valid retained arguments and writable Boolean out-parameter.
    let rc = unsafe { AXUIElementIsAttributeSettable(el.raw(), key.as_CFTypeRef(), &mut yes) };
    ensure!(rc == 0, "cannot establish AX writability");
    Ok(yes != 0)
}
fn point(rect: Rect) -> Point {
    Point {
        x: rect.x as f64 + rect.w as f64 / 2.,
        y: rect.y as f64 + rect.h as f64 / 2.,
    }
}
fn hit(app: &Element, el: &Element, at: Point) -> Result<()> {
    let mut result = ptr::null();
    // SAFETY: AX copy returns an owned element on success; only compare it.
    unsafe {
        let rc = AXUIElementCopyElementAtPosition(app.raw(), at.x as f32, at.y as f32, &mut result);
        ensure!(
            rc == 0 && !result.is_null() && el.matches(&CFType::wrap_under_create_rule(result)),
            "ambiguous click target"
        );
    }
    Ok(())
}
fn post_mouse(
    tree: &AxTree,
    pt: Point,
    secondary: bool,
    double: bool,
    scroll: Option<(i32, i32)>,
) -> Result<()> {
    let button = u32::from(secondary);
    for count in 1..=if double { 2 } else { 1 } {
        for up in [0, 1] {
            // SAFETY: null uses the default event source. Coordinates and
            // fields belong to this event only; AX/CG ownership was rechecked.
            unsafe {
                let p = if let Some((dx, dy)) = scroll {
                    CGEventCreateScrollWheelEvent2(ptr::null(), 0, 2, dy, dx, 0)
                } else {
                    CGEventCreateMouseEvent(ptr::null(), 1 + 2 * button + up, pt, button)
                };
                ensure!(!p.is_null(), "cannot allocate mouse event");
                let _event = CFType::wrap_under_create_rule(p);
                CGEventSetFlags(p, 0);
                CGEventSetLocation(p, pt);
                for field in [91, 92] {
                    CGEventSetIntegerValueField(p, field, tree.window.window_id.into());
                }
                if scroll.is_none() {
                    CGEventSetIntegerValueField(p, 1, count);
                }
                CGEventPostToPid(tree.app.pid as i32, p);
            }
            if scroll.is_some() {
                return Ok(());
            }
        }
    }
    Ok(())
}
fn key(pid: u32, code: u16, flags: u64, unicode: &[u16]) -> Result<()> {
    for down in [true, false] {
        // SAFETY: events are retained until post returns; the buffer contains
        // exactly len UTF-16 code units. No HID/global event tap is used.
        unsafe {
            let p = CGEventCreateKeyboardEvent(ptr::null(), code, down);
            ensure!(!p.is_null(), "cannot allocate keyboard event");
            let _event = CFType::wrap_under_create_rule(p);
            CGEventSetFlags(p, flags);
            if !unicode.is_empty() {
                CGEventKeyboardSetUnicodeString(p, unicode.len(), unicode.as_ptr());
            }
            CGEventPostToPid(pid as i32, p);
        }
    }
    Ok(())
}
fn fill(tree: &AxTree, handles: &Handles, el: &Element, value: &str, append: bool) -> Result<()> {
    handles.check_window()?;
    if !el
        .attr("AXFocused")
        .as_ref()
        .and_then(boolean)
        .unwrap_or(false)
    {
        set(el, "AXFocused", &CFBoolean::from(true))?;
    }
    let prior = || {
        el.attr("AXValue")
            .and_then(|v| v.downcast::<CFString>())
            .map(|s| s.to_string())
            .context("cannot read previous value")
    };
    if settable(el)? {
        let mut text = if append { prior()? } else { String::new() };
        ensure!(text.len() <= 65536, "existing value too long");
        text.push_str(value);
        return set(el, "AXValue", &CFString::new(&text));
    }
    // Do not synthesize global select-all, paste or Enter. Require a proven
    // insertion point and app-local focus before Unicode fallback.
    let length = prior()?.encode_utf16().count() as isize;
    let range = if append {
        CFRange {
            location: length,
            length: 0,
        }
    } else {
        CFRange {
            location: 0,
            length,
        }
    };
    // SAFETY: type 4 is kAXValueTypeCFRange and the range lives until copied.
    let selected = unsafe {
        let p = AXValueCreate(4, ptr::from_ref(&range).cast());
        ensure!(!p.is_null(), "cannot create selection");
        CFType::wrap_under_create_rule(p)
    };
    ensure!(
        !value.is_empty() && value.encode_utf16().count() <= 256,
        "unsupported fallback text length"
    );
    set(el, "AXSelectedTextRange", &selected)?;
    handles.check_window()?;
    ensure!(
        handles
            .app
            .attr("AXFocusedUIElement")
            .is_some_and(|v| el.matches(&v)),
        "focus moved"
    );
    key(
        tree.app.pid,
        0,
        0,
        &value.encode_utf16().collect::<Vec<_>>(),
    )
}
pub(crate) fn perform(frame: &Frame, index: Option<usize>, step: &ComputerStep) -> Result<()> {
    let tree = &frame.tree;
    let handles = frame.native.as_ref().context("no AX frame")?;
    revalidate(tree)?;
    let target = || -> Result<(&Element, Rect)> {
        let i = index.context("missing target")?;
        let el = &handles.elements[i];
        let n = &tree.nodes[i];
        ax::verify(el, n)?;
        let visible = crate::ax_tree::intersect(n.bounds, tree.window.bounds)
            .context("target outside window")?;
        Ok((el, visible))
    };
    match step {
        ComputerStep::Wait { delay_ms } => std::thread::sleep(Duration::from_millis(*delay_ms)),
        ComputerStep::Click {
            double, secondary, ..
        } => {
            let (el, rect) = target()?;
            if !double {
                let action = CFString::new(if *secondary { "AXShowMenu" } else { "AXPress" });
                // SAFETY: retained AX objects. Never retry an ambiguous timeout:
                // the application might already have carried out the action.
                let rc = unsafe { AXUIElementPerformAction(el.raw(), action.as_CFTypeRef()) };
                if rc == 0 {
                    return Ok(());
                }
                ensure!(matches!(rc, -25206 | -25208), "AX action failed ({rc})");
            }
            handles.check_window()?;
            hit(&handles.app, el, point(rect))?;
            post_mouse(tree, point(rect), *secondary, *double, None)?;
        }
        ComputerStep::SetValue { numeric_value, .. } => {
            set(target()?.0, "AXValue", &CFNumber::from(*numeric_value))?
        }
        ComputerStep::Fill { value, append, .. } => {
            fill(tree, handles, target()?.0, value, *append)?
        }
        ComputerStep::PressKey { key_chord } => {
            handles.check_window()?;
            let k = crate::actions::parse_key(key_chord)?;
            key(tree.app.pid, k.code, k.flags, &[])?;
        }
        ComputerStep::Scroll {
            delta_x, delta_y, ..
        } => {
            handles.check_window()?;
            let rect = if index.is_some() {
                target()?.1
            } else {
                tree.window.bounds
            };
            post_mouse(tree, point(rect), false, false, Some((*delta_x, *delta_y)))?;
        }
    }
    Ok(())
}
