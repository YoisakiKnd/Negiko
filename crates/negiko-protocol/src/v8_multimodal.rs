//! Local operator configuration and diagnostics. Credentials are vault references only.
use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}
fn default_stt_model() -> String {
    "whisper-1".into()
}
fn default_stt_lang() -> String {
    "zh".into()
}
fn default_tts_model() -> String {
    "tts-1".into()
}
fn default_tts_voice() -> String {
    "Tingting".into()
}
fn default_tts_rate() -> f32 {
    1.0
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChannelKind {
    #[default]
    Telegram,
    Discord,
    Feishu,
    Webhook,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChannelTargetKind {
    #[default]
    Bot,
    Room,
    CronOnly,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SttDriver {
    #[default]
    LocalWhisper,
    OpenaiCompatible,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TtsDriver {
    #[default]
    SystemNative,
    OpenaiCompatible,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImChannelProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub kind: ChannelKind,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub token_secret: Option<String>,
    #[serde(default)]
    pub webhook_url: Option<String>,
    #[serde(default)]
    pub api_base: Option<String>,
    #[serde(default)]
    pub allowed_senders: Vec<String>,
    #[serde(default)]
    pub default_chat_id: Option<String>,
    #[serde(default)]
    pub target_kind: ChannelTargetKind,
    #[serde(default)]
    pub target_provider_id: Option<String>,
    #[serde(default)]
    pub target_model: Option<String>,
    #[serde(default)]
    pub system_prompt: Option<String>,
    #[serde(default = "default_true")]
    pub notify_cron: bool,
    #[serde(default)]
    pub notify_approvals: bool,
    #[serde(default)]
    pub connected: bool,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub messages_handled: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoiceConfig {
    #[serde(default = "default_true")]
    pub stt_enabled: bool,
    #[serde(default)]
    pub stt_driver: SttDriver,
    #[serde(default)]
    pub stt_provider_id: Option<String>,
    #[serde(default = "default_stt_model")]
    pub stt_model: String,
    #[serde(default = "default_stt_lang")]
    pub stt_language: String,
    #[serde(default)]
    pub local_whisper_bin: Option<String>,
    #[serde(default)]
    pub local_whisper_model_path: Option<String>,
    #[serde(default = "default_true")]
    pub tts_enabled: bool,
    #[serde(default)]
    pub tts_driver: TtsDriver,
    #[serde(default)]
    pub tts_provider_id: Option<String>,
    #[serde(default = "default_tts_model")]
    pub tts_model: String,
    #[serde(default = "default_tts_voice")]
    pub tts_voice: String,
    #[serde(default = "default_tts_rate")]
    pub tts_rate: f32,
    #[serde(default)]
    pub auto_read_replies: bool,
}
impl Default for VoiceConfig {
    fn default() -> Self {
        serde_json::from_str("{}").expect("all voice settings have defaults")
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceDoctorReport {
    pub local_whisper_available: bool,
    #[serde(default)]
    pub local_whisper_path: Option<String>,
    pub system_tts_available: bool,
    pub system_tts_engine: String,
    #[serde(default)]
    pub system_voices: Vec<String>,
    pub recorder_available: bool,
    #[serde(default)]
    pub recorder_engine: Option<String>,
}
