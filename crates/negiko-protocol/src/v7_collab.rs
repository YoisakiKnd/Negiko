use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FallbackModelTarget {
    pub provider_id: String,
    pub model: String,
}

/// Flatten into bot.turn_start to preserve existing Rust variant literals.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnModel {
    pub model: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fallback_targets: Vec<FallbackModelTarget>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_response_id: Option<String>,
}
impl From<String> for TurnModel {
    fn from(model: String) -> Self {
        Self {
            model,
            ..Self::default()
        }
    }
}
impl From<&str> for TurnModel {
    fn from(model: &str) -> Self {
        model.to_owned().into()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotRoomRecord {
    pub id: String,
    pub title: String,
    pub workspace_dir: String,
    pub bot_ids: Vec<String>,
    pub goal: Option<String>,
    pub max_rounds: u32,
    pub budget_tokens: Option<u64>,
    #[serde(default)]
    pub used_tokens: u64,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub messages: Vec<BotRoomMessage>,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotRoomMessage {
    pub id: String,
    pub author_kind: String,
    pub author_id: String,
    pub author_name: String,
    pub model_tag: Option<String>,
    pub text: String,
    #[serde(default)]
    pub mentions: Vec<String>,
    pub created_at_ms: i64,
}

#[cfg(test)]
mod tests {
    use crate::{ControlOp, UnifiedEvent};
    use serde_json::json;
    #[test]
    fn collab_wire_is_flat() {
        let mut wire = json!({"op":"bot.turn_start","thread_id":uuid::Uuid::nil(),"model":"m","provider_id":"p","messages":[],"max_output_tokens":null,"parse_think_tags":false,"previous_response_id":"resp","fallback_targets":[{"provider_id":"b","model":"n"}]});
        let op: ControlOp = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(op).unwrap(), wire);
        wire["unknown"] = json!(true);
        assert!(serde_json::from_value::<ControlOp>(wire).is_err());
        for wire in [
            json!({"kind":"turn_completed","stop_reason":"stop","usage":null}),
            json!({"kind":"turn_completed","stop_reason":"stop","usage":null,"response_id":"resp","ttft_ms":0,"duration_ms":1,"resolved_model":"b:n"}),
        ] {
            let event: UnifiedEvent = serde_json::from_value(wire.clone()).unwrap();
            assert_eq!(serde_json::to_value(event).unwrap(), wire);
        }
    }
}
