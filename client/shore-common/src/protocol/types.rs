use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
#[serde(rename_all = "snake_case")]
pub enum Role {
    User,
    Assistant,
    System,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
pub struct ImageRef {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embed: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

impl ImageRef {
    pub fn is_video(&self) -> bool {
        self.embed.is_some() && is_video_file(&self.path)
    }
}

pub fn is_video_file(file: &str) -> bool {
    let lowered = file.to_ascii_lowercase();
    lowered.ends_with(".mp4") || lowered.ends_with(".webm")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ThinkingSignature {
    Opaque(String),
    OpenrouterDetails(String),
    ZaiReasoning(String),
}

impl ThinkingSignature {
    const OPENROUTER_PREFIX: &'static str = "orrd:";
    const ZAI_PREFIX: &'static str = "zair:";

    pub fn from_wire(s: &str) -> Self {
        if let Some(rest) = s.strip_prefix(Self::OPENROUTER_PREFIX) {
            Self::OpenrouterDetails(rest.to_owned())
        } else if let Some(rest) = s.strip_prefix(Self::ZAI_PREFIX) {
            Self::ZaiReasoning(rest.to_owned())
        } else {
            Self::Opaque(s.to_owned())
        }
    }

    pub fn to_wire(&self) -> String {
        match self {
            Self::Opaque(s) => s.clone(),
            Self::OpenrouterDetails(s) => format!("{}{s}", Self::OPENROUTER_PREFIX),
            Self::ZaiReasoning(s) => format!("{}{s}", Self::ZAI_PREFIX),
        }
    }
}

impl From<&str> for ThinkingSignature {
    fn from(s: &str) -> Self {
        Self::from_wire(s)
    }
}

impl From<String> for ThinkingSignature {
    fn from(s: String) -> Self {
        Self::from_wire(&s)
    }
}

impl Serialize for ThinkingSignature {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_wire())
    }
}

impl<'de> Deserialize<'de> for ThinkingSignature {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(Self::from_wire(&String::deserialize(deserializer)?))
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
#[serde(untagged)]
pub enum ToolResultContent {
    Text(String),
    Blocks(Vec<ContentBlock>),
}

impl From<String> for ToolResultContent {
    fn from(value: String) -> Self {
        Self::Text(value)
    }
}

impl From<&str> for ToolResultContent {
    fn from(value: &str) -> Self {
        Self::Text(value.to_owned())
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ImageSource {
    Base64 { media_type: String, data: String },
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentBlock {
    Text {
        text: String,
    },
    Thinking {
        thinking: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(as = "Option<String>")]
        #[schemars(with = "Option<String>")]
        signature: Option<ThinkingSignature>,
    },
    ToolUse {
        id: String,
        name: String,
        #[ts(type = "unknown")]
        input: serde_json::Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        thought_signature: Option<String>,
    },
    RedactedThinking {
        data: String,
    },
    Image {
        source: ImageSource,
    },
    ToolResult {
        tool_use_id: String,
        content: ToolResultContent,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        is_error: Option<bool>,
    },
}

#[derive(
    Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, schemars::JsonSchema, ts_rs::TS,
)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
#[serde(rename_all = "snake_case")]
pub enum MessageOrigin {
    UserInput,
    AssistantReply,
    Autonomous,
}

#[derive(Serialize, Deserialize, Debug, Clone, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
pub struct Message {
    pub msg_id: String,
    pub role: Role,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub images: Vec<ImageRef>,
    pub content_blocks: Vec<ContentBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternatives: Vec<MessageAlternative>,
    pub timestamp: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<MessageOrigin>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<MessageNote>,
}

#[derive(
    Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, schemars::JsonSchema, ts_rs::TS,
)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
#[serde(rename_all = "snake_case")]
pub enum NotePlace {
    Before,
    Start,
    Instead,
    End,
    After,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
pub struct MessageNote {
    pub place: NotePlace,
    pub text: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
pub struct MessageAlternative {
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub images: Vec<ImageRef>,
    pub content_blocks: Vec<ContentBlock>,
    #[serde(default)]
    pub timestamp: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

impl Message {
    pub fn is_tool_result_only(&self) -> bool {
        if self.role != Role::User {
            return false;
        }
        !self.content_blocks.is_empty()
            && self
                .content_blocks
                .iter()
                .all(|b| matches!(b, ContentBlock::ToolResult { .. }))
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
pub struct TokenCounts {
    #[ts(type = "number")]
    pub input: u64,
    #[ts(type = "number")]
    pub output: u64,
    #[ts(type = "number")]
    pub cache_read: u64,
    #[ts(type = "number")]
    pub cache_write: u64,
}

#[derive(Serialize, Deserialize, Debug, Clone, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
pub struct TimingInfo {
    pub total_ms: u32,
    pub ttft_ms: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
pub struct StreamMetadata {
    pub tokens: TokenCounts,
    pub timing: TimingInfo,
    pub model: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
pub struct CharacterAvatar {
    pub mime_type: String,
    pub data: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, schemars::JsonSchema, ts_rs::TS)]
#[ts(export, export_to = "../../../daemon/src/protocol/")]
pub struct CharacterInfo {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<CharacterAvatar>,
}

impl CharacterInfo {
    pub fn new<N: Into<String>>(name: N) -> Self {
        Self {
            name: name.into(),
            avatar: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thinking_signature_storage_format_is_unchanged() {
        let cases = [
            (ThinkingSignature::Opaque("sig_abc".into()), "\"sig_abc\""),
            (
                ThinkingSignature::OpenrouterDetails(r#"[{"index":0}]"#.into()),
                r#""orrd:[{\"index\":0}]""#,
            ),
            (
                ThinkingSignature::ZaiReasoning("step 1".into()),
                "\"zair:step 1\"",
            ),
        ];
        for (sig, expected_json) in cases {
            let json = serde_json::to_string(&sig).expect("serialize");
            assert_eq!(json, expected_json);
            let back: ThinkingSignature = serde_json::from_str(&json).expect("deserialize");
            assert_eq!(back, sig);
        }
    }

    #[test]
    fn a_signature_shaped_like_a_carrier_fails_closed() {
        let collided = ThinkingSignature::Opaque("orrd:not-really".into());
        let round_tripped = ThinkingSignature::from_wire(&collided.to_wire());
        assert_eq!(
            round_tripped,
            ThinkingSignature::OpenrouterDetails("not-really".into())
        );
    }

    #[test]
    fn only_an_embedded_mp4_or_webm_is_a_video() {
        let picture = |path: &str, embed: Option<&str>| ImageRef {
            path: path.to_owned(),
            embed: embed.map(str::to_owned),
            ..ImageRef::default()
        };
        assert!(picture("clips/sea.MP4", Some("sea")).is_video());
        assert!(picture("clips/sea.webm", Some("sea")).is_video());
        assert!(
            !picture("clips/sea.mp4", None).is_video(),
            "a picture sent as a file is not an embed"
        );
        assert!(!picture("clips/sea.png", Some("sea")).is_video());
        assert!(!is_video_file("sea.mp4.png"));
    }

    #[test]
    fn only_a_user_turn_made_wholly_of_tool_results_is_tool_results_only() {
        let message = |role: Role, content_blocks: Vec<ContentBlock>| Message {
            msg_id: "m_1".to_owned(),
            role,
            content: String::new(),
            images: Vec::new(),
            content_blocks,
            alt_index: None,
            alt_count: None,
            alternatives: Vec::new(),
            timestamp: String::new(),
            provider_key: None,
            model: None,
            origin: None,
            notes: Vec::new(),
        };
        let result = || ContentBlock::ToolResult {
            tool_use_id: "t1".to_owned(),
            content: ToolResultContent::from("done"),
            is_error: None,
        };
        let text = || ContentBlock::Text {
            text: "hi".to_owned(),
        };
        assert!(message(Role::User, vec![result(), result()]).is_tool_result_only());
        assert!(!message(Role::User, vec![result(), text()]).is_tool_result_only());
        assert!(!message(Role::User, vec![text()]).is_tool_result_only());
        assert!(!message(Role::User, Vec::new()).is_tool_result_only());
        assert!(!message(Role::Assistant, vec![result()]).is_tool_result_only());
    }
}
