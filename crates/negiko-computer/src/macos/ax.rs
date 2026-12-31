use super::*;
use crate::ax_tree::LIMIT;
use std::{collections::VecDeque, ffi::c_void};

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXUIElementGetTypeID() -> usize;
    fn AXUIElementGetPid(element: CFTypeRef, pid: *mut i32) -> i32;
    fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
    fn AXUIElementCopyAttributeValue(
        element: CFTypeRef,
        key: CFTypeRef,
        value: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementCopyAttributeValues(
        element: CFTypeRef,
        key: CFTypeRef,
        start: isize,
        limit: isize,
        value: *mut CFArrayRef,
    ) -> i32;
    fn AXUIElementGetAttributeValueCount(
        element: CFTypeRef,
        key: CFTypeRef,
        count: *mut isize,
    ) -> i32;
    fn AXUIElementCopyMultipleAttributeValues(
        element: CFTypeRef,
        keys: CFArrayRef,
        options: u32,
        values: *mut CFArrayRef,
    ) -> i32;
    fn AXValueGetTypeID() -> usize;
    fn AXValueGetValue(value: CFTypeRef, kind: u32, output: *mut c_void) -> u8;
}
/// Only constructed after checking type, owning PID and setting a per-object
/// timeout. Cloning an element retains its CF object, never copies a raw pointer.
pub(super) struct Element(CFType);
impl Element {
    fn new(object: CFType, pid: u32) -> Result<Self> {
        let mut owner = 0;
        // SAFETY: type checked before passing this live retained CF object to AX.
        unsafe {
            ensure!(
                object.type_of() == AXUIElementGetTypeID(),
                "not an AX element"
            );
            ensure!(
                AXUIElementSetMessagingTimeout(object.as_CFTypeRef(), 0.15) == 0,
                "AX timeout unavailable"
            );
            ensure!(
                AXUIElementGetPid(object.as_CFTypeRef(), &mut owner) == 0 && owner == pid as i32,
                "foreign AX element"
            );
        }
        Ok(Self(object))
    }
    pub(super) fn raw(&self) -> CFTypeRef {
        self.0.as_CFTypeRef()
    }
    pub(super) fn matches(&self, other: &CFType) -> bool {
        self.0 == *other
    }
    pub(super) fn attr(&self, key: &str) -> Option<CFType> {
        let key = CFString::new(key);
        let mut value = ptr::null();
        // SAFETY: live typed CF inputs, valid out pointer, Copy rule on success.
        unsafe {
            let rc = AXUIElementCopyAttributeValue(self.raw(), key.as_CFTypeRef(), &mut value);
            (rc == 0 && !value.is_null()).then(|| CFType::wrap_under_create_rule(value))
        }
    }
    fn array(&self, key: &str, limit: usize) -> Result<CFArray> {
        let key = CFString::new(key);
        let mut value = ptr::null();
        // SAFETY: valid AX element and CFString; bounded count and owned array result.
        unsafe {
            let rc = AXUIElementCopyAttributeValues(
                self.raw(),
                key.as_CFTypeRef(),
                0,
                limit as isize,
                &mut value,
            );
            if matches!(rc, -25205 | -25212) {
                return Ok(CFArray::<CFString>::from_CFTypes(&[]).into_untyped());
            }
            ensure!(
                rc == 0 && !value.is_null(),
                "AX children read failed ({rc})"
            );
            Ok(CFArray::wrap_under_create_rule(value))
        }
    }
    fn count(&self, key: &str) -> usize {
        let key = CFString::new(key);
        let mut count = 0;
        // SAFETY: count points to a writable CFIndex.
        let rc = unsafe {
            AXUIElementGetAttributeValueCount(self.raw(), key.as_CFTypeRef(), &mut count)
        };
        if rc == 0 { count.max(0) as usize } else { 0 }
    }
    fn values(&self, keys: &CFArray) -> Result<CFArray> {
        let mut array = ptr::null();
        // SAFETY: keys contains only retained attribute strings. The array is
        // retained under the Copy rule. Individual error entries are type-checked.
        unsafe {
            let rc = AXUIElementCopyMultipleAttributeValues(
                self.raw(),
                keys.as_concrete_TypeRef(),
                0,
                &mut array,
            );
            ensure!(rc == 0 && !array.is_null(), "AX read failed ({rc})");
            Ok(CFArray::wrap_under_create_rule(array))
        }
    }
    pub(super) fn bounds(&self) -> Option<Rect> {
        bounds(&self.attr("AXPosition")?, &self.attr("AXSize")?)
    }
}
fn pair(v: &CFType, kind: u32) -> Option<[f64; 2]> {
    let mut out = [0f64; 2];
    // SAFETY: CGPoint and CGSize on supported macOS ABIs are two CGFloat
    // (f64) fields; no other AXValue types are permitted to write into out.
    unsafe {
        (matches!(kind, 1 | 2)
            && v.type_of() == AXValueGetTypeID()
            && AXValueGetValue(v.as_CFTypeRef(), kind, out.as_mut_ptr().cast()) != 0)
            .then_some(out)
    }
}
fn bounds(position: &CFType, size: &CFType) -> Option<Rect> {
    let [x, y] = pair(position, 1)?;
    let [w, h] = pair(size, 2)?;
    [x, y, w, h].iter().all(|n| n.is_finite()).then(|| Rect {
        x: x.round() as i32,
        y: y.round() as i32,
        w: w.round() as u32,
        h: h.round() as u32,
    })
}
pub(crate) struct Handles {
    pub(super) app: Element,
    pub(super) elements: Vec<Element>,
}
impl Handles {
    pub(super) fn check_window(&self) -> Result<()> {
        let focused = self
            .app
            .attr("AXFocusedWindow")
            .context("target has no focused window")?;
        ensure!(
            self.elements[0].matches(&focused),
            "different window focused inside target app"
        );
        Ok(())
    }
}
fn attributes() -> CFArray {
    let keys = [
        "AXRole",
        "AXSubrole",
        "AXIdentifier",
        "AXTitle",
        "AXDescription",
        "AXValue",
        "AXPosition",
        "AXSize",
        "AXEnabled",
        "AXFocused",
        "AXSelected",
        "AXHidden",
        "AXExpanded",
        "AXPlaceholderValue",
    ]
    .map(CFString::new);
    CFArray::from_CFTypes(&keys).into_untyped()
}
fn describe(attrs: &CFArray) -> AxNode {
    let str_at = |i| at(attrs, i).as_ref().and_then(text).unwrap_or_default();
    let bool_at = |i| at(attrs, i).as_ref().and_then(boolean);
    let role = str_at(0);
    let secure = str_at(1).contains("Secure") || role.contains("Secure");
    let title = [3, 4, 13]
        .into_iter()
        .map(str_at)
        .find(|s| !s.is_empty())
        .unwrap_or_default();
    let bounds = at(attrs, 6)
        .zip(at(attrs, 7))
        .and_then(|(p, s)| bounds(&p, &s))
        .unwrap_or_default();
    let value = if secure {
        String::new()
    } else {
        at(attrs, 5)
            .and_then(|v| text(&v).or_else(|| number(&v).map(|n| n.to_string())))
            .unwrap_or_default()
    };
    let checked = if matches!(role.as_str(), "AXCheckBox" | "AXRadioButton" | "AXSwitch") {
        bool_at(5)
    } else {
        None
    };
    AxNode {
        role,
        identifier: str_at(2),
        title,
        value,
        bounds,
        secure,
        disabled: bool_at(8) == Some(false),
        focused: bool_at(9) == Some(true),
        selected: bool_at(10) == Some(true),
        hidden: bool_at(11) == Some(true),
        expanded: bool_at(12) == Some(true),
        checked,
        ..Default::default()
    }
}
pub(super) fn verify(el: &Element, node: &AxNode) -> Result<()> {
    let live = describe(&el.values(&attributes())?);
    ensure!(
        live.role == node.role
            && live.identifier == node.identifier
            && live.title == node.title
            && live.value == node.value
            && near(live.bounds, node.bounds)
            && !live.hidden
            && !live.disabled
            && !live.secure,
        "AX target drifted"
    );
    Ok(())
}
pub(crate) fn read(pid: u32, id: u32) -> Result<Frame> {
    let app_info = identify(pid)?;
    let report = doctor();
    if !report.ax_trusted {
        return Err(Block(ComputerGate::AxPermissionRequired {
            guidance: report.guidance,
        })
        .into());
    }
    let summary = window(pid, id)?;
    // SAFETY: pid is a verified GUI process. The retained application object
    // stays on this worker until all native operations on the frame finish.
    let app = unsafe {
        let p = AXUIElementCreateApplication(pid as i32);
        ensure!(!p.is_null(), "AX app unavailable");
        Element::new(CFType::wrap_under_create_rule(p), pid)?
    };
    let start = Instant::now();
    let expired = || start.elapsed() >= Duration::from_secs(4);
    let mut chosen = None;
    // Do not assume AX order matches WindowServer z-order. Match by owner and
    // frame; ambiguous same-sized windows fail closed rather than raising one.
    let windows = app.array("AXWindows", 65)?;
    ensure!(windows.len() <= 64, "too many candidate windows");
    for i in 0..windows.len() as usize {
        ensure!(!expired(), "AX window lookup timed out");
        let element = Element::new(at(&windows, i).context("missing AX window")?, pid)?;
        if element.bounds().is_some_and(|b| near(b, summary.bounds))
            && !element
                .attr("AXMinimized")
                .as_ref()
                .and_then(boolean)
                .unwrap_or(false)
        {
            ensure!(chosen.is_none(), "ambiguous AX window");
            chosen = Some(element);
        }
    }
    let root = chosen.context("could not safely match AX window")?;
    let default = root.attr("AXDefaultButton");
    let mut queue = VecDeque::from([(root, None, 0)]);
    if let Some(menu) = app
        .attr("AXMenuBar")
        .and_then(|v| Element::new(v, pid).ok())
    {
        queue.push_back((menu, None, 0));
    }
    let mut elements = Vec::new();
    let mut nodes = Vec::new();
    let mut truncated = false;
    let keys = attributes();
    while let Some((el, parent, depth)) = queue.pop_front() {
        if expired() {
            truncated = true;
            break;
        }
        let attrs = el.values(&keys)?;
        let mut n = describe(&attrs);
        n.default_button = default.as_ref().is_some_and(|v| el.matches(v));
        n.parent = parent;
        if n.role == "AXMenuBar" && !n.expanded {
            n.menu_count = el.count("AXChildren");
        } else if !n.hidden && !n.secure {
            let room = LIMIT - nodes.len() - 1 - queue.len();
            if depth >= 64 || room == 0 {
                truncated = true
            } else {
                let children = el.array("AXChildren", room + 1)?;
                if children.len() as usize > room {
                    truncated = true
                }
                for i in 0..room.min(children.len() as usize) {
                    if expired() {
                        truncated = true;
                        break;
                    }
                    let child = Element::new(at(&children, i).context("missing child")?, pid)?;
                    queue.push_back((child, Some(nodes.len()), depth + 1));
                }
            }
        }
        nodes.push(n);
        elements.push(el);
    }
    ensure!(!nodes.is_empty(), "AX read timed out");
    Ok(Frame {
        tree: AxTree {
            app: app_info,
            window: summary,
            nodes,
            truncated,
        },
        native: Some(Handles { app, elements }),
    })
}
