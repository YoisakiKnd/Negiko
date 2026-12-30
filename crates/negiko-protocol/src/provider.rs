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
        if let Some(key) = self.api_key.filter(|k| !k.trim().is_empty()) {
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
}

impl From<&ProviderProfile> for PublicProviderInfo {
    fn from(profile: &ProviderProfile) -> Self {
        Self {
            provider_id: profile.provider_id.clone(),
            display_name: profile.display_name.clone(),
            protocol: profile.protocol,
            models: profile.models.clone(),
            badge: profile.scope,
        }
    }
}
