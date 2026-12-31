use crate::{AxTree, ComputerStep, Rect};
use anyhow::{Result, ensure};
use std::sync::{Arc, Mutex};
/// In-process test desktop. No platform calls, real input events or live PIDs.
#[derive(Clone)]
pub struct MockDesktopBackend {
    tree: Arc<Mutex<AxTree>>,
    actions: Arc<Mutex<Vec<ComputerStep>>>,
}
impl MockDesktopBackend {
    pub fn new(tree: AxTree) -> Self {
        Self {
            tree: Arc::new(Mutex::new(tree)),
            actions: Default::default(),
        }
    }
    pub fn tree(&self) -> AxTree {
        self.tree.lock().unwrap().clone()
    }
    pub fn edit(&self, edit: impl FnOnce(&mut AxTree)) {
        edit(&mut self.tree.lock().unwrap())
    }
    pub fn actions(&self) -> Vec<ComputerStep> {
        self.actions.lock().unwrap().clone()
    }
    pub(crate) fn perform(
        &self,
        before: &AxTree,
        index: Option<usize>,
        step: &ComputerStep,
    ) -> Result<()> {
        let mut tree = self.tree.lock().unwrap();
        ensure!(
            before.nodes == tree.nodes && before.app == tree.app && before.window == tree.window,
            "mock changed"
        );
        self.actions.lock().unwrap().push(step.clone());
        if let Some(i) = index {
            let n = &mut tree.nodes[i];
            match step {
                ComputerStep::Click { .. } if n.title == "Play" => {
                    n.title = "Pause".into();
                    if let Some(status) = tree.nodes.iter_mut().find(|n| n.identifier == "status") {
                        status.value = "00:01".into()
                    }
                }
                ComputerStep::Click { .. } => {
                    if let Some(v) = &mut n.checked {
                        *v = !*v
                    } else {
                        n.selected = !n.selected
                    }
                }
                ComputerStep::Fill { value, append, .. } => {
                    if !append {
                        n.value.clear()
                    }
                    n.value.push_str(value);
                    n.focused = true;
                }
                ComputerStep::SetValue { numeric_value, .. } => n.value = numeric_value.to_string(),
                _ => (),
            }
        }
        Ok(())
    }
    pub(crate) fn capture(&self, roi: Rect) -> Result<Vec<u8>> {
        ensure!(
            crate::ax_tree::area(roi) <= 4_000_000,
            "mock image too large"
        );
        crate::capture::encode(
            roi.w,
            roi.h,
            png::ColorType::Grayscale,
            &vec![128; crate::ax_tree::area(roi) as usize],
        )
    }
}
