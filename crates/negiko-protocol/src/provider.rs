use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fmt};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ProviderScope {
    #[serde(rename = "shared")]
    ServerShared,
    #[serde(rename = "personal")]
    UserPersonal,
    #[serde(rename = "local")]
    Local,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WireProtocol {
    #[serde(rename = "openai_responses")]
    OpenAiResponses,
    #[serde(rename = "openai_completions")]
    OpenAiCompletions,
    #[serde(rename = "anthropic_messages")]
    AnthropicMessages,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AnthropicAuthStyle {
    #[default]
    #[serde(rename = "x-api-key")]
    XApiKey,
    #[serde(rename = "bearer")]
    Bearer,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelDescriptor {
    pub id: String,
    pub display_name: Option<String>,
    #[serde(default)]
    pub supports_tools: bool,
    #[serde(default)]
    pub supports_vision: bool,
    #[serde(default)]
    pub supports_reasoning: bool,
    pub context_window: Option<u64>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderKeyRoute {
    pub id: String,
    pub pattern: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PublicKeyRoute {
    pub id: String,
    pub pattern: String,
}

impl From<&ProviderKeyRoute> for PublicKeyRoute {
    fn from(route: &ProviderKeyRoute) -> Self {
        Self {
            id: route.id.clone(),
            pattern: route.pattern.clone(),
        }
    }
}

impl fmt::Debug for ProviderKeyRoute {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        PublicKeyRoute::from(self).fmt(f)
    }
}

pub fn missing_key(key: &str) -> bool {
    matches!(key.trim(), "" | "••••••••")
}

pub fn merge_route_keys(routes: &mut [ProviderKeyRoute], stored: &[ProviderKeyRoute]) {
    for route in routes {
        if route.api_key.as_deref().is_none_or(missing_key) {
            route.api_key = stored
                .iter()
                .find(|old| old.id == route.id)
                .and_then(|old| old.api_key.clone());
        }
    }
}

fn matches_glob(pattern: &str, model: &str) -> bool {
    let Some((prefix, rest)) = pattern.split_once('*') else {
        return pattern == model;
    };
    let Some(mut model) = model.strip_prefix(prefix) else {
        return false;
    };
    let mut parts = rest.split('*');
    let suffix = parts.next_back().unwrap_or_default();
    for part in parts {
        let Some((_, tail)) = model.split_once(part) else {
            return false;
        };
        model = tail;
    }
    model.ends_with(suffix)
}

pub fn resolve_api_key_for_model<'a>(
    default_key: &'a str,
    routes: &'a [ProviderKeyRoute],
    model: &str,
) -> &'a str {
    routes
        .iter()
        .find_map(|route| {
            let key = route.api_key.as_deref().filter(|k| !missing_key(k))?;
            route
                .pattern
                .split(',')
                .map(str::trim)
                .any(|p| !p.is_empty() && matches_glob(p, model))
                .then_some(key)
        })
        .unwrap_or(default_key)
}

/// Private configuration. Serialization includes credentials for persistence.
/// Only send [`PublicProviderInfo`] to clients.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderProfile {
    #[serde(alias = "id")]
    pub provider_id: String,
    #[serde(alias = "name")]
    pub display_name: String,
    pub scope: ProviderScope,
    pub owner_user_id: Option<String>,
    pub protocol: WireProtocol,
    pub base_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra_headers: BTreeMap<String, String>,
    #[serde(default)]
    pub auth_style: AnthropicAuthStyle,
    #[serde(default)]
    pub models: Vec<ModelDescriptor>,
    pub daily_requests_per_user: Option<u64>,
    pub daily_tokens_per_user: Option<u64>,
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub timeout_secs: Option<u32>,
    #[serde(default)]
    pub key_routes: Vec<ProviderKeyRoute>,
}

impl fmt::Debug for ProviderProfile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProviderProfile")
            .field("public", &PublicProviderInfo::from(self))
            .finish_non_exhaustive()
    }
}

/// Flat, transient discovery parameters. No values are persisted by a probe.
#[derive(Deserialize)]
pub struct ProviderProbe {
    #[serde(alias = "id")]
    pub provider_id: Option<String>,
    pub base_url: Option<String>,
    pub protocol: Option<WireProtocol>,
    pub api_key: Option<String>,
    pub auth_style: Option<AnthropicAuthStyle>,
    pub extra_headers: Option<BTreeMap<String, String>>,
}
impl ProviderProbe {
    pub fn has_overrides(&self) -> bool {
        self.base_url.is_some()
            || self.protocol.is_some()
            || self.auth_style.is_some()
            || self.api_key.is_some()
            || self.extra_headers.is_some()
    }
    pub fn profile(self, stored: Option<ProviderProfile>) -> Option<ProviderProfile> {
        let mut p = match stored {
            Some(p) => p,
            None => ProviderProfile {
                provider_id: self.provider_id.unwrap_or_default(),
                display_name: String::new(),
                scope: ProviderScope::Local,
                owner_user_id: None,
                protocol: self.protocol?,
                base_url: String::new(),
                api_key: None,
                extra_headers: BTreeMap::new(),
                auth_style: Default::default(),
                models: vec![],
                daily_requests_per_user: None,
                daily_tokens_per_user: None,
                disabled: false,
                pinned: false,
                timeout_secs: None,
                key_routes: vec![],
            },
        };
        if let Some(url) = self.base_url {
            p.base_url = url;
        }
        if let Some(protocol) = self.protocol {
            p.protocol = protocol;
        }
        if let Some(style) = self.auth_style {
            p.auth_style = style;
        }
        if let Some(headers) = self.extra_headers {
            p.extra_headers = headers;
        }
        if let Some(key) = self.api_key.filter(|k| !missing_key(k)) {
            p.api_key = Some(key);
        }
        (!p.base_url.trim().is_empty()).then_some(p)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PublicProviderInfo {
    pub provider_id: String,
    pub display_name: String,
    pub protocol: WireProtocol,
    pub models: Vec<ModelDescriptor>,
    pub badge: ProviderScope,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub disabled: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_secs: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub key_routes: Vec<PublicKeyRoute>,
}

impl From<&ProviderProfile> for PublicProviderInfo {
    fn from(profile: &ProviderProfile) -> Self {
        Self {
            provider_id: profile.provider_id.clone(),
            display_name: profile.display_name.clone(),
            protocol: profile.protocol,
            models: profile.models.clone(),
            badge: profile.scope,
            disabled: profile.disabled,
            pinned: profile.pinned,
            timeout_secs: profile.timeout_secs,
            key_routes: profile.key_routes.iter().map(Into::into).collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn routes_are_ordered_anchored_and_redacted() {
        let mut p: ProviderProfile = serde_json::from_value(serde_json::json!({"id":"p","name":"n","scope":"local","protocol":"openai_responses","base_url":"http://localhost","key_routes":[{"id":"a","pattern":"gpt-4o*, o3-* ,a*b*c","api_key":"secret"},{"id":"b","pattern":"*mini","api_key":"other"}]})).unwrap();
        for (model, key) in [
            ("gpt-4o-mini", "secret"),
            ("o3-", "secret"),
            ("aβbc", "secret"),
            ("mini", "other"),
            ("xaβbc", "base"),
            ("o3", "base"),
        ] {
            assert_eq!(resolve_api_key_for_model("base", &p.key_routes, model), key);
        }
        let stored = p.key_routes.clone();
        p.key_routes[0].api_key = None;
        p.key_routes[1].api_key = Some("••••••••".into());
        merge_route_keys(&mut p.key_routes, &stored);
        assert_eq!(stored, p.key_routes);
        assert!(!format!("{p:?}").contains("secret"));
        assert!(
            !serde_json::to_string(&PublicProviderInfo::from(&p))
                .unwrap()
                .contains("api_key")
        );
    }
}
