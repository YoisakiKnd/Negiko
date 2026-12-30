use negiko_node::{
    NodeHandle,
    config::{ConfigPaths, NodeConfig},
};
use negiko_protocol::{ProviderProfile, ProviderScope, SecurityMode};
use std::fs;
use tempfile::tempdir;

#[test]
fn bootstrap_creates_only_missing_files_and_honors_hub_flag() {
    let dir = tempdir().unwrap();
    let paths = ConfigPaths::resolve(Some(dir.path().join("new/negiko"))).unwrap();
    let cfg = paths.load_or_init().unwrap();
    assert!(paths.node_file.is_file());
    assert!(cfg.hub.enabled && cfg.allowed_roots.is_empty());
    assert_eq!(cfg.security_mode, SecurityMode::PromptHighRisk);
    assert!(
        NodeConfig::parse("[hub]\nurl='https://example.org'")
            .unwrap()
            .hub
            .enabled
    );
    let user = "node_name='unique'\n[hub]\nenabled=false\n";
    fs::write(&paths.node_file, user).unwrap();
    let cfg = paths.load_or_init().unwrap();
    assert_eq!(cfg.node_name, "unique");
    assert!(!cfg.hub.enabled);
    assert_eq!(fs::read_to_string(&paths.node_file).unwrap(), user);
    fs::write(&paths.node_file, "invalid:").unwrap();
    assert!(paths.load_or_init().is_err());
    assert_eq!(fs::read_to_string(&paths.node_file).unwrap(), "invalid:");
}

fn profile() -> ProviderProfile {
    serde_json::from_value(serde_json::json!({
        "provider_id":"desk", "display_name":"Desk", "scope":"local",
        "protocol":"anthropic_messages", "base_url":"https://api.example.com/v1",
        "api_key":"secret1", "extra_headers":{"X-Token":"secret2"},"models":[{"id":"m"}]
    }))
    .unwrap()
}

#[test]
fn private_provider_crud_is_atomic_shared_and_persistent() {
    let dir = tempdir().unwrap();
    let paths = ConfigPaths::resolve(Some(dir.path().into())).unwrap();
    let node = NodeHandle::new(paths.load_or_init().unwrap()).unwrap();
    let other = node.clone();
    let mut p = profile();
    let public = node.upsert_local_provider(p.clone()).unwrap();
    assert_eq!(other.public_providers(), [public]);
    assert_eq!(paths.load().unwrap().providers, [p.clone()]);
    let json = serde_json::to_string(&node.public_providers()).unwrap();
    for private in ["secret", "api_key", "extra_headers", "base_url"] {
        assert!(!json.contains(private));
    }
    let file = dir.path().join("providers.toml");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o077, 0);
    }
    for key in [None, Some(String::new())] {
        let mut edit = p.clone();
        edit.api_key = key;
        edit.extra_headers.clear();
        other.upsert_local_provider(edit).unwrap();
        assert_eq!(paths.load().unwrap().providers, [p.clone()]);
    }
    p.display_name = "renamed".into();
    p.api_key = Some("rotated".into());
    other.upsert_local_provider(p.clone()).unwrap();
    assert_eq!(paths.load().unwrap().providers, [p]);
    let reopened = NodeHandle::new(paths.load().unwrap()).unwrap();
    assert_eq!(reopened.public_providers(), node.public_providers());
    assert!(reopened.remove_local_provider("desk").unwrap());
    assert!(!reopened.remove_local_provider("desk").unwrap());
    assert!(paths.load().unwrap().providers.is_empty());
    // Force the final atomic rename to fail. The in-memory mutation must roll back.
    fs::remove_file(&file).unwrap();
    fs::create_dir(&file).unwrap();
    assert!(reopened.upsert_local_provider(profile()).is_err());
    assert!(reopened.public_providers().is_empty());
}

#[test]
fn programmatic_provider_store_does_not_require_files() {
    let node = NodeHandle::new(NodeConfig::default()).unwrap();
    let mut p = profile();
    p.scope = ProviderScope::ServerShared;
    assert!(node.upsert_local_provider(p).is_err());
    let public = node.upsert_local_provider(profile()).unwrap();
    assert_eq!(node.public_providers(), [public]);
    assert!(node.remove_local_provider("desk").unwrap());
}
