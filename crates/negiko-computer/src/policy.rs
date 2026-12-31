use crate::{apps::validate_bundle, gate};
use anyhow::{Result, ensure};
use negiko_protocol::{ApprovedAppEntry, ComputerActionLogEntry, ComputerEngineConfig};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    time::{SystemTime, UNIX_EPOCH},
};

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppPolicy {
    pub config: ComputerEngineConfig,
    pub approvals: Vec<ApprovedAppEntry>,
}
impl AppPolicy {
    pub fn grant(&mut self, bundle_id: String, app_name: String) -> Result<()> {
        validate_bundle(&bundle_id)?;
        ensure!(
            !app_name.trim().is_empty() && app_name.len() <= 512,
            "invalid application name"
        );
        gate::allowed_name(&app_name)?;
        self.revoke(&bundle_id);
        self.approvals.push(ApprovedAppEntry {
            bundle_id,
            app_name,
            approved_at_ms: now_ms(),
            last_used_at_ms: None,
        });
        Ok(())
    }
    pub fn revoke(&mut self, id: &str) {
        self.approvals.retain(|a| a.bundle_id != id);
    }
    /// The OS-provided identity is always rechecked independently of saved grants.
    pub fn authorize(&mut self, id: &str, name: &str) -> Result<bool> {
        gate::allowed_name(id)?;
        gate::allowed_name(name)?;
        if let Some(entry) = self.approvals.iter_mut().find(|a| a.bundle_id == id) {
            entry.last_used_at_ms = Some(now_ms());
            return Ok(true);
        }
        Ok(!self.config.ask_before_new_app)
    }
}
#[derive(Default)]
pub struct ActionLog(VecDeque<ComputerActionLogEntry>);
impl ActionLog {
    pub fn push(&mut self, entry: ComputerActionLogEntry) {
        self.0.push_front(entry);
        self.0.truncate(100);
    }
    pub fn entries(&self) -> Vec<ComputerActionLogEntry> {
        self.0.iter().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grants_never_override_denylist() -> Result<()> {
        let mut p = AppPolicy::default();
        let id = "org.example.notes";
        assert!(!p.authorize(id, "Notes")?);
        p.grant(id.into(), "Notes".into())?;
        assert!(p.authorize(id, "Notes")?);
        assert!(p.approvals[0].last_used_at_ms.is_some());
        assert!(p.authorize(id, "Terminal").is_err());
        p.revoke(id);
        assert!(!p.authorize(id, "Notes")?);
        p.config.ask_before_new_app = false;
        assert!(p.authorize(id, "Notes")?);
        for bad in [
            "com.apple.Terminal",
            "com.apple.keychainaccess",
            "com.apple.systempreferences",
            "app.negiko",
        ] {
            assert!(p.grant(bad.into(), "App".into()).is_err());
            assert!(p.authorize(bad, "App").is_err());
        }
        Ok(())
    }
    #[test]
    fn newest_hundred_only() {
        let mut log = ActionLog::default();
        for i in 0..135 {
            log.push(ComputerActionLogEntry {
                timestamp_ms: i,
                bundle_id: String::new(),
                window_title: String::new(),
                action_summary: String::new(),
                outcome: "ok".into(),
                saved_tokens: 0,
            });
        }
        let entries = log.entries();
        assert_eq!(entries.len(), 100);
        assert_eq!(entries[0].timestamp_ms, 134);
        assert_eq!(entries[99].timestamp_ms, 35);
    }
}
